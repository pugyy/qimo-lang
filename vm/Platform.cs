using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Globalization;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using L = System.Collections.Generic.List<object>;
using D = System.Collections.Generic.Dictionary<string, object>;
using System.Net;
using System.Net.Sockets;
using System.Net.Http;
using System.Net.Http.Headers;

partial class VM
{
    static T Keep<T>(T v)
        where T : IDisposable
    {
        lock (handles)
            handles.Add(v);
        return v;
    }

    static void Close(IDisposable v)
    {
        lock (handles)
        {
            if (handles.Remove(v))
                v.Dispose();
        }
    }

    class DB : IDisposable
    {
#if PORTABLE
 const string dll="sqlite3";
#else
        const string dll = "winsqlite3.dll";
#endif
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int sqlite3_open16(string name, out IntPtr db);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_close(IntPtr db);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_busy_timeout(IntPtr db, int ms);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern IntPtr sqlite3_errmsg16(IntPtr db);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_prepare16_v2(IntPtr db, IntPtr sql, int n, out IntPtr st, out IntPtr tail);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_finalize(IntPtr st);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_step(IntPtr st);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_bind_parameter_count(IntPtr st);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int sqlite3_bind_text16(IntPtr st, int i, string s, int count, IntPtr free);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_column_count(IntPtr st);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern IntPtr sqlite3_column_name16(IntPtr st, int i);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern IntPtr sqlite3_column_text16(IntPtr st, int i);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_column_bytes16(IntPtr st, int i);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_changes(IntPtr db);
        [DllImport(dll, CallingConvention = CallingConvention.Cdecl)]
        static extern int sqlite3_total_changes(IntPtr db);
        IntPtr db;
        void Check(int code)
        {
            if (code != 0)
                throw new Exception(db == IntPtr.Zero ? "无法打开数据库" : Marshal.PtrToStringUni(sqlite3_errmsg16(db)));
        }

        public DB(string name)
        {
            if (name.Contains("\0"))
                throw new Exception("无效路径");
            try
            {
                Check(sqlite3_open16(name, out db));
                Check(sqlite3_busy_timeout(db, 3000));
                Run("PRAGMA foreign_keys=ON", new L(), false);
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        public void Dispose()
        {
            if (db != IntPtr.Zero)
            {
                Check(sqlite3_close(db));
                db = IntPtr.Zero;
            }
        }

        public object Run(string sql, L values, bool query)
        {
            if (db == IntPtr.Zero)
                throw new Exception("数据库已关闭");
            if (sql.Contains("\0"))
                throw new Exception("无效 SQL");
            IntPtr ptr = Marshal.StringToHGlobalUni(sql), stmt = IntPtr.Zero, tail;
            try
            {
                Check(sqlite3_prepare16_v2(db, ptr, -1, out stmt, out tail));
                if (stmt == IntPtr.Zero || !string.IsNullOrWhiteSpace(Marshal.PtrToStringUni(tail)))
                    throw new Exception("每次需要一条 SQL");
                if (sqlite3_bind_parameter_count(stmt) != values.Count)
                    throw new Exception("SQL 参数数量不符");
                for (int j = 0; j < values.Count; j++)
                {
                    string p = (string)values[j];
                    Check(sqlite3_bind_text16(stmt, j + 1, p, p.Length * 2, new IntPtr(-1)));
                }

                int n = sqlite3_column_count(stmt);
                if ((n > 0) != query)
                    throw new Exception("请区分查询SQL与执行SQL");
                int before = sqlite3_total_changes(db);
                var rows = new L();
                for (;;)
                {
                    int code = sqlite3_step(stmt);
                    if (code == 101)
                        break;
                    if (code != 100)
                        Check(code);
                    var row = new D();
                    for (int j = 0; j < n; j++)
                    {
                        string key = Marshal.PtrToStringUni(sqlite3_column_name16(stmt, j));
                        IntPtr col = sqlite3_column_text16(stmt, j);
                        row.Add(key, col == IntPtr.Zero ? "" : Marshal.PtrToStringUni(col, sqlite3_column_bytes16(stmt, j) / 2));
                    }

                    rows.Add(row);
                }

                return query ? (object)rows : (long)(before == sqlite3_total_changes(db) ? 0 : sqlite3_changes(db));
            }
            finally
            {
                if (stmt != IntPtr.Zero)
                    sqlite3_finalize(stmt);
                Marshal.FreeHGlobal(ptr);
            }
        }
    }

    string Request(string url, string body, string mime)
    {
        var uri = new Uri(url);
        if (uri.Scheme != "https" && uri.Scheme != "http")
            throw new Exception("只支持 HTTP/HTTPS");
        using (var client = new HttpClient())
        {
            client.Timeout = TimeSpan.FromSeconds(15);
            client.MaxResponseContentBufferSize = 8 * 1024 * 1024;
            using (var msg = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, uri))
            {
                if (body != null)
                {
                    msg.Content = new ByteArrayContent(utf.GetBytes(body));
                    msg.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(mime);
                }

                using (var res = client.SendAsync(msg, cancel).GetAwaiter().GetResult())
                {
                    res.EnsureSuccessStatusCode();
                    return utf.GetString(res.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()).TrimStart('\ufeff');
                }
            }
        }
    }

    class Server : IDisposable
    {
        public TcpListener Listen;
        public Server(int port)
        {
            Listen = new TcpListener(IPAddress.Loopback, port);
            Listen.Start(32);
        }

        public void Dispose()
        {
            Listen.Stop();
        }
    }

    class Link : IDisposable
    {
        TcpClient client;
        NetworkStream stream;
        public Link(TcpClient c)
        {
            client = c;
            client.ReceiveTimeout = client.SendTimeout = 10000;
            stream = client.GetStream();
        }

        public string Receive()
        {
            using (var b = new MemoryStream())
            {
                while (b.Length <= 1048576)
                {
                    int c = stream.ReadByte();
                    if (c == -1)
                        throw new Exception("连接已关闭");
                    if (c == 10)
                        return utf.GetString(b.ToArray()).TrimEnd('\r');
                    b.WriteByte((byte)c);
                }

                throw new Exception("单行超过 1 MiB");
            }
        }

        public bool Send(string s)
        {
            if (s.Contains("\n") || s.Contains("\r") || utf.GetByteCount(s) > 1048576)
                throw new Exception("需要单行，最多 1 MiB");
            byte[] b = utf.GetBytes(s + "\n");
            stream.Write(b, 0, b.Length);
            return true;
        }

        public void Dispose()
        {
            client.Close();
        }
    }

    static object Connect(string host, int port)
    {
        var c = new TcpClient();
        try
        {
            if (!c.ConnectAsync(host, port).Wait(10000))
                throw new Exception("连接超时");
            return Keep(new Link(c));
        }
        catch
        {
            c.Close();
            throw;
        }
    }

    object Platform(string k, object[] a)
    {
        object v = a.Length == 0 ? null : a[0];
        switch (k)
        {
            case "打开库":
                return Try(() => Keep(new DB((string)v)));
            case "关库":
                return Try(() =>
                {
                    Close((DB)v);
                    return true;
                });
            case "执行SQL":
            case "查询SQL":
                return Try(() => ((DB)v).Run((string)a[1], (L)a[2], k == "查询SQL"));
            case "开始事务":
            case "提交事务":
            case "回滚事务":
                return Try(() =>
                {
                    ((DB)v).Run(k == "开始事务" ? "BEGIN" : k == "提交事务" ? "COMMIT" : "ROLLBACK", new L(), false);
                    return true;
                });
            case "网页读取":
                return Try(() => Request((string)v, null, null));
            case "网页提交":
                return Try(() => Request((string)v, (string)a[1], (string)a[2]));
            case "本机监听":
                return Try(() => Keep(new Server(checked((int)(long)v))));
            case "监听端口":
                return (long)((IPEndPoint)((Server)v).Listen.LocalEndpoint).Port;
            case "停止监听":
                Close((Server)v);
                return null;
            case "连接到":
                return Try(() => Connect((string)v, checked((int)(long)a[1])));
            case "接受连接":
                return Try(() =>
                {
                    var server = ((Server)v).Listen;
                    int remaining = 100;
                    while (remaining > 0 && !server.Server.Poll(100000, SelectMode.SelectRead))
                    {
                        CheckCancellation();
                        remaining--;
                    }

                    if (remaining == 0)
                        throw new Exception("等候连接超时");
                    return Keep(new Link(server.AcceptTcpClient()));
                });
            case "发送行":
                return Try(() => ((Link)v).Send((string)a[1]));
            case "接收行":
                return Try(() => ((Link)v).Receive());
            case "断开":
                Close((Link)v);
                return null;
            default:
                return UI(k, a);
        }
    }
}
