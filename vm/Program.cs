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

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
partial class VM
{
    class X
    {
        public byte Op;
        public string Name, T, Loc;
        public X[] A;
        public object Literal;
        public L StaticList;
    }

    class S
    {
        public byte Op;
        public string Name, T, Loc, Err;
        public bool Mut;
        public string[] Keys, Types, Options, Ends;
        public string[][] Edges, Names;
        public long[][] Cuts, Low, High;
        public int[] Grid;
        public string[] Why, Out;
        public X E;
        public X[] Pre, Post;
        public S[] Body, Alt;
        public int Find(long[] input)
        {
            int ix = 0;
            for (int j = 0; j < input.Length; j++)
            {
                int p = Array.BinarySearch(Cuts[j], input[j]);
                if (p < 0)
                    p = ~p - 1;
                ix = ix * Cuts[j].Length + p;
            }

            return Grid[ix];
        }
    }

#if !AOT
    sealed class Reader : BinaryReader
    {
        public Reader(Stream s) : base(s)
        {
        }

        int Count()
        {
            int n = ReadInt32();
            if (n < 0 || n > BaseStream.Length - BaseStream.Position)
                throw new InvalidDataException("指令长度错误");
            return n;
        }

        string Str()
        {
            return Encoding.UTF8.GetString(ReadBytes(Count()));
        }

        T[] Many<T>(Func<T> next)
        {
            T[] a = new T[Count()];
            for (int j = 0; j < a.Length; j++)
                a[j] = next();
            return a;
        }

        X Expr()
        {
            StackCheck("解码");
            byte op = ReadByte();
            if (op == 0)
                return null;
            var x = new X
            {
                Op = op,
                Name = Str(),
                T = Str(),
                Loc = Str(),
                A = Many(Expr)
            };
            if (op == 15)
            {
                x.Literal = x.A.Select(t => t.Literal).ToArray();
                x.StaticList = new L((object[])x.Literal);
            }

            if (op == 1)
                x.Literal = long.Parse(x.Name);
            if (op == 2)
                x.Literal = double.Parse(x.Name);
            if (op == 3)
                x.Literal = x.Name;
            return x;
        }

        S Stmt()
        {
            StackCheck("解码");
            var s = new S
            {
                Op = ReadByte(),
                Name = Str(),
                T = Str(),
                Loc = Str(),
                Err = Str(),
                Mut = ReadBoolean()
            };
            if (s.Op == 32)
            {
                s.Err = Str();
                return s;
            }

            if (s.Op == 34)
            {
                s.Pre = Many(Expr);
                return s;
            }

            if (s.Op == 35)
            {
                s.Cuts = Many(() => Many(ReadInt64));
                return s;
            }

            if (s.Op >= 40)
            {
                int n = Count();
                s.Keys = new string[n];
                s.Types = new string[n];
                for (int i = 0; i < n; i++)
                {
                    s.Keys[i] = Str();
                    s.Types[i] = Str();
                }

                s.Pre = Many(Expr);
                s.Post = Many(Expr);
                s.Options = Many(Str);
                if (s.Op == 45)
                {
                    s.Ends = Many(Str);
                    s.Edges = Many(() => new[] { Str(), Str(), Str() });
                    return s;
                }

                if (s.Op == 46)
                {
                    s.Names = new string[n][];
                    s.Cuts = new long[n][];
                    for (int i = 0; i < n; i++)
                    {
                        s.Names[i] = Many(Str);
                        s.Cuts[i] = Many(ReadInt64);
                    }

                    s.Grid = Many(ReadInt32);
                    int m = Count();
                    s.Low = new long[m][];
                    s.High = new long[m][];
                    s.Why = new string[m];
                    s.Out = new string[m];
                    for (int i = 0; i < m; i++)
                    {
                        s.Why[i] = Str();
                        s.Low[i] = new long[n];
                        s.High[i] = new long[n];
                        for (int j = 0; j < n; j++)
                        {
                            s.Low[i][j] = ReadInt64();
                            s.High[i][j] = ReadInt64();
                        }

                        s.Out[i] = Str();
                    }

                    return s;
                }

                s.Body = Many(Stmt);
                return s;
            }

            s.E = Expr();
            s.Body = Many(Stmt);
            s.Alt = Many(Stmt);
            return s;
        }

        public void Run()
        {
            BaseStream.Seek(-8, SeekOrigin.End);
            int size = ReadInt32();
            if (Encoding.ASCII.GetString(ReadBytes(4)) != "QVM1" || size < 0 || size > BaseStream.Length - 8)
                throw new InvalidDataException("缺少 QVM1 程序");
            BaseStream.Seek(-8L - size, SeekOrigin.End);
            byte mode = ReadByte();
            byte q = ReadByte(), m = ReadByte(), major = ReadByte(), minor = ReadByte();
            if (mode > 2 || q != 81 || m != 77 || major != 1 || (minor != 1 && minor != 2))
                throw new InvalidDataException("不支持该程序格式，运行器需要 QVM 1.1 或 1.2 [E501]");
            int permissions = ReadInt32();
            Policy(permissions);
            bool test = mode == 1;
            foreach (S s in Many(Stmt))
                defs.Add(s.Name, s);
            S[] initial = Many(Stmt), program = Many(Stmt);
            byte[] data = ReadBytes(Count());
            string license = Str();
            if (BaseStream.Position != BaseStream.Length - 8)
                throw new InvalidDataException("程序数据长度不符 [E501]");
            if (data.Length != 0)
            {
                if (args.Length == 1 && args[0] == "--qimo-licenses")
                {
                    Console.WriteLine(license);
                    return;
                }

                LoadWords(data);
            }

#if EMIT
 new Generator().Write(initial,program,permissions,data,license,args[0]);return;
#else
            var v = new VM();
            v.Block(initial, globals);
            if (test)
                v.Tests(program);
            else
                v.Block(program, new Frame(globals));
#endif
        }
    }

#endif
    static readonly Dictionary<string, S> defs = new Dictionary<string, S>();
    static string[] args;
    static readonly Frame globals = new Frame(null);
    static readonly UTF8Encoding utf = new UTF8Encoding(false, true);
    static string stop;
    [STAThread]
    public static int Main(string[] a)
    {
        int status = 1;
        var worker = new Thread(() =>
        {
            status = Start(a);
        }, 16 * 1024 * 1024);
#if !PORTABLE
        worker.SetApartmentState(ApartmentState.STA);
#endif
        worker.Start();
        worker.Join();
        return status;
    }

    static void StackCheck(string loc)
    {
        try
        {
            System.Runtime.CompilerServices.RuntimeHelpers.EnsureSufficientExecutionStack();
        }
        catch (InsufficientExecutionStackException)
        {
            throw new Fault(loc + "  调用过深，请检查递归");
        }
    }

    static int Start(string[] a)
    {
        try
        {
#if !FORMS
            if (!Console.IsOutputRedirected)
                Console.OutputEncoding = new UTF8Encoding(false);
            if (!Console.IsInputRedirected)
                Console.InputEncoding = new UTF8Encoding(false);
#endif
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });
            Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
            Console.SetIn(new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)));
            CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
            Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
            args = a;
            stop = Environment.GetEnvironmentVariable("QIMO_DEBUG");
#if AOT
 new VM().StartNative();
#else
            using (var r = new Reader(File.OpenRead(typeof(VM).Assembly.Location)))
                r.Run();
#endif
            return 0;
        }
        catch (Exception e)
        {
#if FORMS
 if(!Console.IsErrorRedirected && stop==null && Environment.GetEnvironmentVariable("QIMO_GUI_TEST")==null)System.Windows.Forms.MessageBox.Show(e.Message,"契墨");
#endif
            Console.Error.WriteLine("契墨  " + e.Message);
            return 1;
        }
        finally
        {
            foreach (var h in handles)
                h.Dispose();
        }
    }

    static List<IDisposable> handles = new List<IDisposable>();
    class Frame : D
    {
        public Frame Outer;
        public Frame(Frame parent)
        {
            Outer = parent;
        }

        public Frame Owner(string k)
        {
            for (Frame f = this; f != null; f = f.Outer)
                if (f.ContainsKey(k))
                    return f;
            throw new Exception("没有绑定 " + k);
        }

        public HashSet<string> Shared = new HashSet<string>();
        public void Share(string k)
        {
            if (this[k] is L || this[k] is D)
                Shared.Add(k);
        }

        public object Get(string k)
        {
            object value;
            for (Frame owner = this; owner != null; owner = owner.Outer)
            {
                if (owner.TryGetValue(k, out value))
                {
                    if (value is L || value is D && !(value is Rec))
                        owner.Shared.Add(k);
                    return value;
                }
            }

            throw new Exception("没有绑定 " + k);
        }
    }

    class Unit
    {
        public object N;
        public string U;
        public override string ToString()
        {
            return Text(N) + U;
        }
    }

    class Rec : D
    {
        public S Def;
        public override string ToString()
        {
            return Def.Name.Split('@')[0] + "（" + string.Join("，", Def.Keys.Select(k => k + "=" + Text(this[k]))) + "）";
        }
    }

    class Reply
    {
        public object Value;
        public string Error;
    }

    static Reply Success(object v)
    {
        return new Reply
        {
            Value = v
        };
    }

    static Reply Fail(string s)
    {
        return new Reply
        {
            Error = s
        };
    }

    static object Try(Func<object> fn)
    {
        try
        {
            return Success(fn());
        }
        catch (Exception e)
        {
            return Fail(e.Message);
        }
    }

    static string Inner(string s)
    {
        int i = s.IndexOf('[') + 1;
        return s.Substring(i, s.Length - i - 1);
    }

    static object Raw(object o)
    {
        return o is Unit ? ((Unit)o).N : o;
    }

    static object With(object o, string t)
    {
        if (string.IsNullOrEmpty(t) || t == "小数" || t == "整数")
            return o;
        return new Unit
        {
            N = o,
            U = t.StartsWith("小数[") ? Inner(t) : t
        };
    }

    static string Text(object o)
    {
        if (o == null)
            return "空";
        if (o is bool)
            return (bool)o ? "真" : "假";
        if (o is double)
            return ((double)o).ToString("R", CultureInfo.InvariantCulture);
        if (o is L)
            return "[" + string.Join(" ", ((L)o).Select(Text)) + "]";
        if (o is D && !(o is Rec))
            return "{" + string.Join("，", ((D)o).OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => p.Key + "=" + Text(p.Value))) + "}";
        return o.ToString();
    }

    static double Real(object x)
    {
        if (x is double)
            return (double)x;
        long n = (long)x;
        double v = n;
        if (v >= 9223372036854775808.0 || (long)v != n)
            throw new Exception("整数转小数会丢失精度，请用整除或先换算单位 [E110]");
        return v;
    }

    static double Finite(double d)
    {
        if (double.IsNaN(d) || double.IsInfinity(d))
            throw new Exception("小数运算溢出或无效 [E110]");
        return d;
    }

    static int Compare(object x, object y)
    {
        if (x is string)
            return CompareUnicode((string)x, (string)y);
        if (x is double || y is double)
            return Real(x).CompareTo(Real(y));
        if (x is IComparable)
            return ((IComparable)x).CompareTo(y);
        return object.Equals(x, y) ? 0 : 1;
    }

    static long Bits(long a, long b, string k)
    {
        if (k == "&")
            return a & b;
        if (k == "|")
            return a | b;
        if (k == "^")
            return a ^ b;
        if (b < 0 || b > 63)
            throw new Exception("移位量须在 0..63 [E110]");
        return k == "<<" ? a << (int)b : a >> (int)b;
    }

    static int CompareUnicode(string a, string b)
    {
        for (int j = 0; j < Math.Min(a.Length, b.Length); j++)
            if (a[j] != b[j])
            {
                int c = a[j], d = b[j];
                if (char.IsSurrogate(a[j]))
                    c += 65536;
                if (char.IsSurrogate(b[j]))
                    d += 65536;
                return c - d;
            }

        return a.Length - b.Length;
    }

    static object Binary(string op, object x, object y, string t)
    {
        x = Raw(x);
        y = Raw(y);
        switch (op)
        {
            case "&":
            case "|":
            case "^":
            case "<<":
            case ">>":
                return Bits((long)x, (long)y, op);
            case "==":
                return Compare(x, y) == 0;
            case "!=":
                return Compare(x, y) != 0;
            case "<":
                return Compare(x, y) < 0;
            case ">":
                return Compare(x, y) > 0;
            case "<=":
                return Compare(x, y) <= 0;
            case ">=":
                return Compare(x, y) >= 0;
            case "+":
                if (x is string)
                    return (string)x + (string)y;
                break;
        }

        if (x is double || y is double || op == "/")
        {
            double a = Real(x), b = Real(y);
            if (op == "/" && b == 0)
                throw new Exception("除数为零 [E110]");
            return With(Finite(op == "+" ? a + b : op == "-" ? a - b : op == "*" ? a * b : a / b), t);
        }

        try
        {
            checked
            {
                long a = (long)x, b = (long)y;
                if ((op == "%" || op == "整除") && b == 0)
                    throw new Exception("除数不能为零 [E110]");
                return With(op == "+" ? a + b : op == "-" ? a - b : op == "*" ? a * b : op == "整除" ? a / b : b == -1 ? 0L : a % b, t);
            }
        }
        catch (OverflowException)
        {
            throw new Exception((op == "+" ? "加法" : op == "-" ? "减法" : op == "*" ? "乘法" : "整除") + "溢出 [E110]");
        }
    }
}
