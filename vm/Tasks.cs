using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Collections.Concurrent;

partial class VM
{
    CancellationToken cancel;
    Group group;
    static int inFlight;
    static Dictionary<string, object> Stats()
    {
        lock (handles)
            return new Dictionary<string, object>
            {
                {
                    "托管字节",
                    GC.GetTotalMemory(false)
                },
                {
                    "资源数",
                    (long)handles.Count
                },
                {
                    "任务数",
                    (long)Volatile.Read(ref inFlight)
                },
                {
                    "回收次数",
                    (long)GC.CollectionCount(0)
                }
            };
    }

    void CheckCancellation()
    {
        cancel.ThrowIfCancellationRequested();
    }

    class Mail : IDisposable
    {
        public BlockingCollection<string> Messages;
        public Mail(long n)
        {
            if (n < 1 || n > 65536)
                throw new Fault("通道容量范围 1..65536");
            Messages = new BlockingCollection<string>((int)n);
        }

        public void Dispose()
        {
            Messages.Dispose();
        }
    }

    class Group
    {
        public CancellationTokenSource Source;
        public List<Task<object>> Jobs = new List<Task<object>>();
        public void Stop()
        {
            Source.Cancel();
        }

        public Task<object> Launch(S fn, object[] input)
        {
            if (stop != null)
                throw new Fault("任务启动需要非交互运行");
            Source.Token.ThrowIfCancellationRequested();
            if (Jobs.Count >= 4096)
                throw new Fault("单组最多 4096 个任务");
            if (Interlocked.Increment(ref inFlight) > 32)
            {
                Interlocked.Decrement(ref inFlight);
                throw new Fault("同时最多运行 32 个任务");
            }

            try
            {
                var job = Task.Factory.StartNew<object>(() =>
                {
                    try
                    {
                        var worker = new VM
                        {
                            cancel = Source.Token
                        };
                        worker.CheckCancellation();
                        return worker.Call(fn, input);
                    }
                    finally
                    {
                        Interlocked.Decrement(ref inFlight);
                    }
                }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
                Jobs.Add(job);
                return job;
            }
            catch
            {
                Interlocked.Decrement(ref inFlight);
                throw;
            }
        }

        public Exception Join()
        {
            Exception failure = null;
            foreach (var t in Jobs)
            {
                try
                {
                    t.GetAwaiter().GetResult();
                }
                catch (Exception e)
                {
                    if (failure == null && !(Source.IsCancellationRequested && Cancelled(e)))
                    {
                        failure = e;
                        Stop();
                    }
                }
            }

            return failure;
        }
    }

    static bool Cancelled(Exception ex)
    {
        while (ex != null)
        {
            if (ex is OperationCanceledException)
                return true;
            ex = ex.InnerException;
        }

        return false;
    }

#if !AOT
    Jump GroupBlock(S s, Frame f)
    {
        var outer = group;
        var g = new Group
        {
            Source = CancellationTokenSource.CreateLinkedTokenSource(cancel, CancellationToken.None)
        };
        var frame = new Frame(f);
        frame[s.Name] = g;
        group = g;
        try
        {
            Jump j;
            try
            {
                j = Block(s.Body, new Frame(frame));
            }
            catch
            {
                g.Stop();
                g.Join();
                throw;
            }

            var failure = g.Join();
            if (failure != null)
                throw failure;
            return j;
        }
        finally
        {
            group = outer;
            g.Source.Dispose();
        }
    }
#endif
}
