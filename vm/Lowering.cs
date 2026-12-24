#if !AOT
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
using E = System.Linq.Expressions.Expression;
using Variable = System.Linq.Expressions.ParameterExpression;
using LabelTarget = System.Linq.Expressions.LabelTarget;

// 将可证明无外部副作用的表达式与控制流转成带类型的 IL 局部变量。
// 仅在生成阶段允许放弃优化。执行开始后绝不重试，以免重复产生副作用。
partial class VM
{
    static readonly bool optimize = Environment.GetEnvironmentVariable("QIMO_ENGINE") != "tree";
    static readonly bool special = optimize && Environment.GetEnvironmentVariable("QIMO_SPECIAL") != "0";
    static readonly bool trace = Environment.GetEnvironmentVariable("QIMO_TRACE") == "1";
    delegate long Numeric(long a, long b, long c, long d, int depth);
    delegate void Loop(Frame f, long lo, long hi, L source);
    sealed class NotLowerable : Exception
    {
    }

    sealed class Lower
    {
        readonly Dictionary<string, Variable> locals = new Dictionary<string, Variable>();
        readonly List<Variable> vars = new List<Variable>();
        readonly List<E> init = new List<E>(), commit = new List<E>();
        readonly HashSet<string> modified = new HashSet<string>();
        readonly Variable frame = E.Parameter(typeof(Frame), "outer"), depth = E.Parameter(typeof(int), "depth");
        readonly LabelTarget result = E.Label(typeof(long));
        S method;
        public Numeric compiled;
        Variable builder;
        string accumulated;
        static E C(object v)
        {
            return E.Constant(v);
        }

        static E Box(E v)
        {
            return E.Convert(v, typeof(object));
        }

        static E Helper(string name, params E[] a)
        {
            return E.Call(typeof(Lower), name, null, a);
        }

        static E Discard(E e)
        {
            return E.Block(e, E.Empty());
        }

        static Type TypeOf(string t)
        {
            switch (t)
            {
                case "整数":
                    return typeof(long);
                case "文本":
                    return typeof(string);
                case "布尔":
                    return typeof(bool);
                case "小数":
                    return typeof(double);
            }

            if (t.StartsWith("列表["))
                return typeof(L);
            if (t.StartsWith("字典["))
                return typeof(D);
            throw new NotLowerable();
        }

        Variable Local(Type t, string name)
        {
            var p = E.Variable(t, name);
            vars.Add(p);
            return p;
        }

        Variable Bind(string name, Type type)
        {
            if (name == accumulated)
                throw new NotLowerable();
            Variable v;
            if (!locals.TryGetValue(name, out v))
            {
                if (method != null)
                    throw new NotLowerable();
                v = Local(type, name);
                locals.Add(name, v);
                init.Add(E.Assign(v, E.Convert(Helper("Read", frame, C(name)), type)));
            }

            if (v.Type != type)
                throw new NotLowerable();
            return v;
        }

        static object Read(Frame f, string key)
        {
            return f.Owner(key)[key];
        }

        static void Write(Frame f, string key, object value)
        {
            f.Owner(key)[key] = value;
        }

        static long IncBy(long a, long b, string loc)
        {
            try
            {
                return checked(a + b);
            }
            catch (OverflowException)
            {
                throw new Fault(loc + "  加法溢出 [E110]");
            }
        }

        static long DecBy(long a, long b, string loc)
        {
            try
            {
                return checked(a - b);
            }
            catch (OverflowException)
            {
                throw new Fault(loc + "  减法溢出 [E110]");
            }
        }

        static long Times(long a, long b, string loc)
        {
            try
            {
                return checked(a * b);
            }
            catch (OverflowException)
            {
                throw new Fault(loc + "  乘法溢出 [E110]");
            }
        }

        static long Mod(long a, long b, string loc)
        {
            if (b == 0)
                throw new Fault(loc + "  除数不能为零 [E110]");
            return b == -1 ? 0 : a % b;
        }

        static long BitOp(long a, long b, string op, string loc)
        {
            try
            {
                return Bits(a, b, op);
            }
            catch (Exception e)
            {
                throw Error(loc, e);
            }
        }

        static object At(L a, long n, string loc)
        {
            try
            {
                return a[Index(n, a.Count)];
            }
            catch (Exception ex)
            {
                throw Error(loc, ex);
            }
        }

        static string CharAt(string a, long n, string loc)
        {
            try
            {
                var chars = Chars(a);
                return chars[Index(n, chars.Length)];
            }
            catch (Exception ex)
            {
                throw Error(loc, ex);
            }
        }

        static long ParseInt(string a, string loc)
        {
            try
            {
                return Integer(a);
            }
            catch (Exception ex)
            {
                throw Error(loc, ex);
            }
        }

        static L Split(string a, string b)
        {
            return new L(b.Length == 0 ? Chars(a) : a.Split(new[] { b }, StringSplitOptions.None));
        }

        static long Len(string a)
        {
            return Chars(a).LongLength;
        }

        static object Fetch(D a, string key, object fallback)
        {
            object v;
            return a.TryGetValue(key, out v) ? v : fallback;
        }

        static void Append(L a, object v)
        {
            if (v is string)
                tries.Remove(a);
            a.Add(v);
        }

        static void Put(D a, string k, object v)
        {
            a[k] = v;
        }

        static void Guard(int depth, string loc)
        {
            if (depth >= 160)
                throw new Fault(loc + "  调用过深，请检查递归");
        }

        E Expr(X x)
        {
            var a = x.A;
            string k = x.Name;
            switch (x.Op)
            {
                case 1:
                case 2:
                case 3:
                    return C(x.Literal);
                case 4:
                    if (k == "真" || k == "假")
                        return C(k == "真");
                    return Bind(k, TypeOf(x.T));
                case 6:
                    if (k != "-")
                        return E.Not(Expr(a[0]));
                    if (x.T != "整数")
                        throw new NotLowerable();
                    return Helper("DecBy", C(0L), Expr(a[0]), C(x.Loc));
                case 7:
                case 13:
                {
                    var l = Expr(a[0]);
                    var r = Expr(a[1]);
                    switch (k)
                    {
                        case "且":
                            return E.AndAlso(l, r);
                        case "或":
                            return E.OrElse(l, r);
                        case "==":
                            return E.Equal(l, r);
                        case "!=":
                            return E.NotEqual(l, r);
                        case "<":
                            return E.LessThan(l, r);
                        case ">":
                            return E.GreaterThan(l, r);
                        case "<=":
                            return E.LessThanOrEqual(l, r);
                        case ">=":
                            return E.GreaterThanOrEqual(l, r);
                    }

                    if (k == "+" && x.T == "文本")
                        return E.Call(typeof(string).GetMethod("Concat", new[] { typeof(string), typeof(string) }), l, r);
                    if (x.T != "整数" || k == "/")
                        throw new NotLowerable();
                    if (x.Op == 13)
                    {
                        if (k == "+")
                            return E.Add(l, r);
                        if (k == "-")
                            return E.Subtract(l, r);
                        if (k == "*")
                            return E.Multiply(l, r);
                    }

                    switch (k)
                    {
                        case "+":
                            return Helper("IncBy", l, r, C(x.Loc));
                        case "-":
                            return Helper("DecBy", l, r, C(x.Loc));
                        case "*":
                            return Helper("Times", l, r, C(x.Loc));
                        case "%":
                            return Helper("Mod", l, r, C(x.Loc));
                    }

                    return Helper("BitOp", l, r, C(k), C(x.Loc));
                }

                case 11:
                    if (a[0].T == "文本")
                        return Helper("CharAt", Expr(a[0]), Expr(a[1]), C(x.Loc));
                    return E.Convert(Helper("At", Expr(a[0]), Expr(a[1]), C(x.Loc)), TypeOf(x.T));
                case 8:
                case 14:
                    if (method != null && k == method.Name)
                    {
                        var args = new List<E>();
                        foreach (var y in a)
                            args.Add(Expr(y));
                        while (args.Count < 4)
                            args.Add(C(0L));
                        args.Add(E.Add(depth, C(1)));
                        return E.Invoke(E.Field(C(this), "compiled"), args);
                    }

                    switch (k)
                    {
                        case "整数":
                            return Helper("ParseInt", Expr(a[0]), C(x.Loc));
                        case "文本":
                            if (a[0].T != "整数" && a[0].T != "文本" && a[0].T != "布尔")
                                throw new NotLowerable();
                            return E.Call(typeof(VM), "Text", null, Box(Expr(a[0])));
                        case "长度":
                            var obj = Expr(a[0]);
                            return a[0].T == "文本" ? Helper("Len", obj) : E.Convert(E.Property(obj, "Count"), typeof(long));
                        case "分割":
                            return Helper("Split", Expr(a[0]), Expr(a[1]));
                        case "取值":
                            return E.Convert(Helper("Fetch", Expr(a[0]), Expr(a[1]), Box(Expr(a[2]))), TypeOf(x.T));
                        case "追加":
                        case "记入":
                            if (x.Op != 14 || method != null || a[0].Op != 4)
                                throw new NotLowerable();
                            var target = Bind(a[0].Name, k == "追加" ? typeof(L) : typeof(D));
                            var v = Expr(a[a.Length - 1]);
                            if (v.Type == typeof(L) || v.Type == typeof(D))
                                throw new NotLowerable();
                            return k == "追加" ? Helper("Append", target, Box(v)) : Helper("Put", target, Expr(a[1]), Box(v));
                    }

                    break;
            }

            throw new NotLowerable();
        }

        E BlockOf(S[] statements)
        {
            var seq = new List<E>();
            var declared = new List<string>();
            foreach (var s in statements)
            {
                switch (s.Op)
                {
                    case 20:
                    {
                        if (s.Mut || locals.ContainsKey(s.Name) || s.Name == accumulated)
                            throw new NotLowerable();
                        var value = Expr(s.E);
                        if (value.Type == typeof(D) || value.Type == typeof(L) && !(s.E.Op == 8 && s.E.Name == "分割"))
                            throw new NotLowerable();
                        var local = Local(value.Type, s.Name);
                        locals.Add(s.Name, local);
                        declared.Add(s.Name);
                        seq.Add(E.Assign(local, value));
                        break;
                    }

                    case 21:
                    {
                        if (method != null)
                            throw new NotLowerable();
                        if (s.Name == accumulated)
                        {
                            var suffix = Expr(s.E.A[1]);
                            seq.Add(E.Call(builder, typeof(StringBuilder).GetMethod("Append", new[] { typeof(string) }), suffix));
                            break;
                        }

                        var v = Expr(s.E);
                        if (v.Type == typeof(D) || v.Type == typeof(L))
                            throw new NotLowerable();
                        var dst = Bind(s.Name, v.Type);
                        if (modified.Add(s.Name))
                            commit.Add(Helper("Write", frame, C(s.Name), Box(dst)));
                        seq.Add(E.Assign(dst, v));
                        break;
                    }

                    case 22:
                        seq.Add(Expr(s.E));
                        break;
                    case 23:
                        seq.Add(E.IfThenElse(Expr(s.E), BlockOf(s.Body), BlockOf(s.Alt)));
                        break;
                    case 24:
                        if (method == null)
                            throw new NotLowerable();
                        seq.Add(E.Return(result, Expr(s.E)));
                        break;
                    default:
                        throw new NotLowerable();
                }
            }

            foreach (string name in declared)
                locals.Remove(name);
            seq.Add(E.Empty());
            return E.Block(seq);
        }

        public Numeric Function(S s)
        {
            if (s.Op != 40 || s.T != "整数" || s.Keys.Length > 4 || s.Types.Any(t => t != "整数") || s.Pre.Length + s.Post.Length != 0)
                throw new NotLowerable();
            method = s;
            var pars = new List<Variable>();
            for (int j = 0; j < 4; j++)
            {
                var p = E.Parameter(typeof(long));
                pars.Add(p);
                if (j < s.Keys.Length)
                    locals.Add(s.Keys[j], p);
            }

            pars.Add(depth);
            var body = BlockOf(s.Body);
            compiled = E.Lambda<Numeric>(E.Block(vars, Helper("Guard", depth, C(s.Loc)), body, E.Label(result, C(0L))), pars).Compile();
            return compiled;
        }

        public Loop For(S s, bool range)
        {
            var lo = E.Parameter(typeof(long));
            var hi = E.Parameter(typeof(long));
            var source = E.Parameter(typeof(L));
            var index = Local(typeof(long), "index");
            init.Add(E.Assign(index, lo));
            var iteration = new List<E>();
            if (range)
                locals.Add(s.Name, index);
            else
            {
                var t = TypeOf(Inner(s.E.T));
                var item = Local(t, s.Name);
                locals.Add(s.Name, item);
                iteration.Add(E.Assign(item, E.Convert(E.Property(source, "Item", E.Convert(index, typeof(int))), t)));
            }

            if (s.Body.Length == 1 && s.Body[0].Op == 21)
            {
                var z = s.Body[0];
                var value = z.E;
                if (value.Op == 7 && value.T == "文本" && value.Name == "+" && value.A[0].Op == 4 && value.A[0].Name == z.Name)
                {
                    accumulated = z.Name;
                    builder = Local(typeof(StringBuilder), "buffer");
                    init.Add(E.Assign(builder, E.New(typeof(StringBuilder).GetConstructor(new[] { typeof(string) }), E.Convert(Helper("Read", frame, C(z.Name)), typeof(string)))));
                    commit.Add(Helper("Write", frame, C(z.Name), E.Call(builder, typeof(StringBuilder).GetMethod("ToString", Type.EmptyTypes))));
                }
            }

            iteration.Add(BlockOf(s.Body));
            iteration.Add(E.PostIncrementAssign(index));
            var done = E.Label();
            var cond = E.IfThen(E.GreaterThanOrEqual(index, hi), E.Break(done));
            iteration.Insert(0, cond);
            init.Add(E.Loop(E.Block(iteration), done));
            init.AddRange(commit);
            init.Add(E.Empty());
            return E.Lambda<Loop>(E.Block(vars, init), frame, lo, hi, source).Compile();
        }
    }

    readonly Dictionary<S, Numeric> numeric = new Dictionary<S, Numeric>();
    readonly Dictionary<S, Loop> loops = new Dictionary<S, Loop>();
    readonly Dictionary<S, int> attempts = new Dictionary<S, int>();
    static bool Unsupported(Exception e)
    {
        return e is NotLowerable || e is InvalidOperationException || e is ArgumentException || e is NotSupportedException || e is MemberAccessException;
    }

    bool TryNumber(S s, object[] p, out long answer)
    {
        answer = 0;
        if (!optimize || stop != null || s.Op != 40 || s.T != "整数")
            return false;
        Numeric fn;
        if (!numeric.TryGetValue(s, out fn))
        {
            int count;
            attempts.TryGetValue(s, out count);
            if (count < 48)
            {
                attempts[s] = count + 1;
                return false;
            }

            try
            {
                fn = new Lower().Function(s);
            }
            catch (Exception e)
            {
                if (!Unsupported(e))
                    throw;
                fn = null;
            }

            numeric[s] = fn;
            if (trace && fn != null)
                Console.Error.WriteLine("IL 函数 " + s.Name);
        }

        if (fn == null)
            return false;
        answer = fn(p.Length > 0 ? (long)p[0] : 0, p.Length > 1 ? (long)p[1] : 0, p.Length > 2 ? (long)p[2] : 0, p.Length > 3 ? (long)p[3] : 0, stack.Count);
        return true;
    }

    bool TryLoop(S s, Frame f)
    {
        if (!optimize || stop != null)
            return false;
        var x = s.E;
        bool range = x.Op == 8 && x.Name == "范围" && x.T == "列表[整数]";
        long start = 0, end;
        L list = null;
        if (range)
        {
            if (x.A.Any(t => t.Op != 1 && t.Op != 4))
                return false;
            start = (long)Eval(x.A[0], f);
            end = (long)Eval(x.A[1], f);
        }
        else if (x.Op == 4 && x.T.StartsWith("列表["))
        {
            list = (L)f.Owner(x.Name)[x.Name];
            end = list.Count;
        }
        else
            return false;
        if (end <= start || (decimal)end - start < 2048)
            return false;
        Loop code;
        if (!loops.TryGetValue(s, out code))
        {
            try
            {
                code = new Lower().For(s, range);
            }
            catch (Exception e)
            {
                if (!Unsupported(e))
                    throw;
                code = null;
            }

            loops[s] = code;
            if (trace && code != null)
                Console.Error.WriteLine("IL 循环 " + s.Loc);
        }

        if (code == null)
            return false;
        code(f, start, end, list);
        return true;
    }
}
#endif

