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
using Big = System.Numerics.BigInteger;

partial class VM
{
    class Fault : Exception
    {
        public Fault(string s, Exception e) : base(s, e)
        {
        }

        public Fault(string s) : base(s)
        {
        }
    }

    static Fault Error(string loc, Exception e)
    {
        return e as Fault ?? new Fault(loc + "  " + (e is OverflowException ? "整数运算溢出 [E110]" : e.Message), e);
    }

#if !AOT
    object Eval(X x, Frame f)
    {
        try
        {
            var a = x.A;
            string k = x.Name;
            switch (x.Op)
            {
                case 1:
                case 2:
                case 3:
                    return x.Literal;
                case 4:
                    if (k == "真")
                        return true;
                    if (k == "假")
                        return false;
                    if (k == "空")
                        return null;
                    return f.Get(k);
                case 5:
                    return With(Eval(a[0], f), x.T);
                case 6:
                    object v = Eval(a[0], f);
                    if (k == "~")
                        return ~(long)v;
                    if (k != "-")
                        return !(bool)v;
                    return Binary("-", 0L, v, x.T);
                case 13:
                    if (!optimize)
                        return Binary(k, Eval(a[0], f), Eval(a[1], f), x.T);
                    long a0 = (long)Raw(Eval(a[0], f)), b0 = (long)Raw(Eval(a[1], f));
                    unchecked
                    {
                        return With(k == "+" ? a0 + b0 : k == "-" ? a0 - b0 : k == "*" ? a0 * b0 : b0 == -1 ? 0L : a0 % b0, x.T);
                    }

                case 7:
                    object left = Eval(a[0], f);
                    if (k == "且")
                        return (bool)left && (bool)Eval(a[1], f);
                    if (k == "或")
                        return (bool)left || (bool)Eval(a[1], f);
                    return Binary(k, left, Eval(a[1], f), x.T);
                case 8:
                case 12:
                case 14:
                    if (k == "置" || k == "追加" || k == "记入")
                    {
                        string key = a[0].Name;
                        Frame dst = f.Owner(key);
                        var index = Eval(a[1], f);
                        var item = a.Length == 3 ? Eval(a[2], f) : null;
                        if ((!optimize || x.Op != 14) && dst.Shared.Remove(key))
                        {
                            object orig = dst[key];
                            dst[key] = orig is L ? (object)new L((L)orig) : new D((D)orig);
                        }

                        if (dst[key] is L)
                            tries.Remove((L)dst[key]);
                        if (k == "追加")
                            ((L)dst[key]).Add(index);
                        else if (k == "置")
                        {
                            var l = (L)dst[key];
                            l[Index(index, l.Count)] = item;
                        }
                        else
                            ((D)dst[key])[(string)index] = item;
                        return null;
                    }

                    if (k == "分词" && a.Length == 2 && a[1].Op == 15)
                        return Segment((string)Eval(a[0], f), a[1].StaticList);
                    object[] p = new object[a.Length];
                    for (int j = 0; j < a.Length; j++)
                    {
                        bool borrow = j == 0 && a[j].Op == 4 && a[j].Name != "空" && a[j].Name != "真" && a[j].Name != "假" && (k == "长度" || k == "取值" || k == "键集" || (k == "输出" || k == "JSON" || k == "文本") && (a[j].T.StartsWith("列表[") || a[j].T.StartsWith("字典[")));
                        p[j] = borrow ? f.Owner(a[j].Name)[a[j].Name] : Eval(a[j], f);
                    }

                    S def;
                    if (defs.TryGetValue(k, out def))
                        return Call(def, p, x.Op == 12, false);
                    return Builtin(x, p);
                case 15:
                    return new L((object[])x.Literal);
                case 9:
                    var list = new L(a.Length);
                    foreach (X item in a)
                        list.Add(Eval(item, f));
                    return list;
                case 10:
                    return ((D)Eval(a[0], f))[k];
                case 11:
                    var src = Eval(a[0], f);
                    var ix = Eval(a[1], f);
                    if (src is string)
                    {
                        var chars = Chars((string)src);
                        return chars[Index(ix, chars.Length)];
                    }

                    var seq = (L)src;
                    return seq[Index(ix, seq.Count)];
            }

            throw new Exception("非法指令");
        }
        catch (Exception e)
        {
            throw Error(x.Loc, e);
        }
    }

#endif
    static int Index(object i, int n)
    {
        long ix = (long)i;
        if (ix < 0 || ix >= n)
            throw new Exception("下标 " + ix + " 越界，长度为 " + n + " [E110]");
        return (int)ix;
    }

    static object Label(string t, string label)
    {
        if (t == "布尔")
            return label == "真";
        if (t == "文本" || (defs.ContainsKey(t) && defs[t].Op != 43))
            return label;
        return With(long.Parse(label), t);
    }

    static object skipped = new object ();
    readonly Stack<string> stack = new Stack<string>();
    object Call(S d, object[] p, bool why = false, bool probe = false)
    {
        if (d.Op == 43)
            return With(p[0], d.Name);
        if (d.Op == 42)
        {
            var r = new Rec
            {
                Def = d
            };
            for (int j = 0; j < p.Length; j++)
                r.Add(d.Keys[j], p[j]);
            return r;
        }

        if (d.Op == 46)
        {
            long[] v = new long[p.Length];
            for (int i = 0; i < v.Length; i++)
                v[i] = d.Names[i].Length == 0 ? (long)Raw(p[i]) : Array.IndexOf(d.Names[i], Text(p[i]));
            int row = d.Find(v);
            return why ? d.Why[row] : Label(d.T, d.Out[row]);
        }

#if AOT
 return InvokeNative(d.Name,p);
#else
        if (stack.Count > 24)
            StackCheck(d.Loc);
        long valueIL;
        if (!cancel.CanBeCanceled && TryNumber(d, p, out valueIL))
            return valueIL;
        if (stack.Count >= 160)
            throw new Fault(d.Loc + "  调用过深，请检查递归");
        stack.Push(d.Name);
        try
        {
            Frame f = new Frame(globals);
            for (int j = 0; j < p.Length; j++)
                f.Add(d.Keys[j], p[j]);
            foreach (var x in d.Pre)
                if (!(bool)Eval(x, f))
                {
                    if (probe)
                        return skipped;
                    throw new Fault(x.Loc + "  " + d.Name + " 未满足要求  " + Args(d, p) + " [E301]");
                }

            Jump end = Block(d.Body, new Frame(f));
            object val = end == null ? null : end.Value;
            var reply = val as Reply;
            if (reply != null && reply.Error != null)
                return val;
            object result = reply == null ? val : reply.Value;
            f["结果"] = result;
            foreach (var x in d.Post)
                if (!(bool)Eval(x, f))
                    throw new Fault(x.Loc + "  " + d.Name + " 未满足保证  " + Args(d, p) + " 结果=" + Text(result) + " [E301]");
            return val;
        }
        finally
        {
            stack.Pop();
        }
#endif
    }

    static string Args(S d, object[] p)
    {
        return string.Join(" ", p.Select((v, i) => d.Keys[i] + "=" + Text(v)));
    }

#if !AOT
    class Jump
    {
        public int Op, Depth;
        public object Value;
    }

    IEnumerable<object> Items(X e, Frame f)
    {
        if (e.Op == 8 && e.Name == "范围")
        {
            var start = Eval(e.A[0], f);
            var stopAt = Eval(e.A[1], f);
            long end = (long)Raw(stopAt);
            for (long j = (long)Raw(start); j < end; j++)
                yield return start is Unit ? With(j, ((Unit)start).U) : j;
        }
        else
        {
            object seq = Eval(e, f);
            foreach (object v in seq is string ? (IEnumerable<object>)Chars((string)seq) : (L)seq)
                yield return v;
        }
    }

    // 范围累加的专用指令。仅识别同一局部变量、同一下标和正字面量除数。
    // 前 n 个非负整数的余数和。用大整数拆成整周期和尾段，避免计算本身溢出。
    static Big Prefix(Big n, long m)
    {
        Big r = n % m;
        return (n / m) * m * (m - 1) / 2 + r * (r - 1) / 2;
    }

    bool Sum(S s, Frame f)
    {
        if (stop != null || s.E.Op != 8 || s.E.Name != "范围" || s.Body.Length != 1)
            return false;
        var z = s.Body[0];
        X x = z.E;
        if (z.Op != 21 || z.Name == s.Name || x.Op != 7 || x.Name != "+" || x.T != "整数" || x.A[0].Op != 4 || x.A[0].Name != z.Name)
            return false;
        var y = x.A[1];
        if ((y.Op != 7 && y.Op != 13) || y.Name != "%" || y.A[0].Op != 4 || y.A[0].Name != s.Name || y.A[1].Op != 1 || (long)y.A[1].Literal < 1)
            return false;
        long mod = (long)y.A[1].Literal, lo = (long)Eval(s.E.A[0], f), hi = (long)Eval(s.E.A[1], f);
        var dst = f.Owner(z.Name);
        long n = (long)dst[z.Name];
        if (lo >= hi)
            return true;
        // 负段单调不增，正段单调不减。过零时先检查最低点，再检查最终值。
        try
        {
            if (lo < 0)
                n = (long)((Big)n - Prefix(-(Big)lo + 1, mod) + Prefix(-(Big)Math.Min(hi, 0L) + 1, mod));
            if (hi > 0)
                n = (long)((Big)n + Prefix(hi, mod) - Prefix(Math.Max(lo, 0L), mod));
        }
        catch (OverflowException ex)
        {
            throw Error(x.Loc, new Exception("加法溢出 [E110]", ex));
        }

        dst[z.Name] = n;
        return true;
    }

    // 无别名的频数更新。输入仍按顺序求值，每项仍检查整数溢出。
    bool Tally(S s, Frame f)
    {
        if (stop != null || s.Body.Length != 1 || s.Body[0].Op != 22)
            return false;
        X call = s.Body[0].E;
        if (call.Op != 14 || call.Name != "记入")
            return false;
        X key = call.A[1], plus = call.A[2];
        if (key.Op != 4 || key.Name != s.Name || plus.Op != 7 || plus.Name != "+" || plus.T != "整数" || plus.A[1].Op != 1)
            return false;
        X get = plus.A[0];
        string dest = call.A[0].Name;
        if (get.Op != 8 || get.Name != "取值" || get.A[0].Op != 4 || get.A[0].Name != dest || get.A[1].Op != 4 || get.A[1].Name != s.Name || get.A[2].Op != 1)
            return false;
        var dict = (D)f.Owner(dest)[dest];
        long initial = (long)get.A[2].Literal, inc = (long)plus.A[1].Literal;
        foreach (string word in Items(s.E, f))
        {
            object old;
            long n = dict.TryGetValue(word, out old) ? (long)old : initial;
            try
            {
                dict[word] = checked(n + inc);
            }
            catch (OverflowException e)
            {
                throw Error(plus.Loc, new Exception("加法溢出 [E110]", e));
            }
        }

        return true;
    }

    Jump Block(S[] body, Frame f)
    {
        foreach (var s in body)
        {
            try
            {
                if (stop != null)
                    Pause(s, f);
                CheckCancellation();
                Jump j = null;
                switch (s.Op)
                {
                    case 37:
                        var acquired = (Reply)Eval(s.E, f);
                        if (acquired.Error != null)
                            throw new Fault(s.Loc + "  " + acquired.Error + " [E302]");
                        var scope = new Frame(f);
                        scope[s.Name] = acquired.Value;
                        try
                        {
                            j = Block(s.Body, new Frame(scope));
                        }
                        finally
                        {
                            Close((IDisposable)acquired.Value);
                        }

                        break;
                    case 38:
                        j = GroupBlock(s, f);
                        break;
                    case 39:
                        var inputs = s.E.A.Select(y => Eval(y, f)).ToArray();
                        f[s.Name] = group.Launch(defs[s.E.Name], inputs);
                        break;
                    case 20:
                        f[s.Name] = Eval(s.E, f);
                        f.Share(s.Name);
                        break;
                    case 21:
                        var dst = f.Owner(s.Name);
                        dst[s.Name] = Eval(s.E, f);
                        dst.Share(s.Name);
                        break;
                    case 22:
                        Eval(s.E, f);
                        break;
                    case 23:
                        j = Block((bool)Eval(s.E, f) ? s.Body : s.Alt, new Frame(f));
                        break;
                    case 24:
                        return new Jump
                        {
                            Op = 24,
                            Value = Eval(s.E, f)
                        };
                    case 25:
                        if (!cancel.CanBeCanceled && (special && (Sum(s, f) || Tally(s, f)) || TryLoop(s, f)))
                            break;
                        foreach (object v in Items(s.E, f))
                        {
                            CheckCancellation();
                            Frame local = new Frame(f);
                            local[s.Name] = v;
                            local.Share(s.Name);
                            j = Block(s.Body, new Frame(local));
                            if (j == null)
                                continue;
                            if (j.Op == 24 || --j.Depth > 0)
                                return j;
                            bool done = j.Op == 27;
                            j = null;
                            if (done)
                                break;
                        }

                        break;
                    case 26:
                        while ((bool)Eval(s.E, f))
                        {
                            CheckCancellation();
                            j = Block(s.Body, new Frame(f));
                            if (j == null)
                                continue;
                            if (j.Op == 24 || --j.Depth > 0)
                                return j;
                            bool done = j.Op == 27;
                            j = null;
                            if (done)
                                break;
                            if (stop != null)
                                Pause(s, f);
                        }

                        break;
                    case 27:
                    case 28:
                        return new Jump
                        {
                            Op = s.Op,
                            Depth = s.Name == "" ? 1 : int.Parse(s.Name)
                        };
                    case 29:
                        if (!(bool)Eval(s.E, f))
                            throw new Exception("断言失败");
                        break;
                    case 30:
                        Reply rep = (Reply)Eval(s.E, f);
                        if (rep.Error != null)
                        {
                            var bad = new Frame(f);
                            bad[s.Err] = rep.Error;
                            j = Block(s.Alt, new Frame(bad));
                        }
                        else
                        {
                            f[s.Name] = rep.Value;
                            f.Share(s.Name);
                        }

                        break;
                    case 31:
                        string label = Text(Eval(s.E, f));
                        j = Block(s.Body.First(a => a.Name == label).Body, new Frame(f));
                        break;
                    case 32:
                        Console.WriteLine(s.Err);
                        break;
                    default:
                        throw new Exception("指令不在执行段 " + s.Op);
                }

                if (j != null)
                    return j;
            }
            catch (Exception ex)
            {
                throw Error(s.Loc, ex);
            }
        }

        return null;
    }

    HashSet<string> breaks = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    int stepDepth = -1;
    bool initialized;
    void Pause(S s, Frame f)
    {
        if (!initialized)
        {
            initialized = true;
            if (stop == "*")
                stepDepth = int.MaxValue;
            else
                foreach (var bp in stop.Split(','))
                    breaks.Add(bp);
        }

        string line = s.Loc.Substring(0, s.Loc.LastIndexOf(':'));
        string row = line.Substring(line.LastIndexOf(':') + 1);
        if (stepDepth < stack.Count && !breaks.Contains(line) && !breaks.Contains(row))
            return;
        Console.Error.WriteLine("暂停 " + s.Loc + " " + (stack.Count > 0 ? stack.Peek() : "入口"));
        while (true)
        {
            Console.Error.WriteLine("调试>");
            string cmd = Console.ReadLine();
            if (cmd == null)
                cmd = "继续";
            string[] p = cmd.Trim().Split(new[] { ' ' }, 2);
            switch (p[0])
            {
                case "c":
                case "继续":
                    stepDepth = -1;
                    return;
                case "s":
                case "步入":
                    stepDepth = int.MaxValue;
                    return;
                case "n":
                case "下一步":
                    stepDepth = stack.Count;
                    return;
                case "o":
                case "跳出":
                    stepDepth = stack.Count - 1;
                    return;
                case "q":
                case "退出":
                    throw new Fault("调试已终止");
                case "栈":
                case "bt":
                    Console.Error.WriteLine(string.Join(" ← ", stack) + " ← 入口");
                    break;
                case "断点":
                case "b":
                    if (p.Length == 2)
                        breaks.Add(p[1]);
                    Console.Error.WriteLine(string.Join(", ", breaks));
                    break;
                case "清除":
                    if (p.Length == 2)
                        breaks.Remove(p[1]);
                    else
                        breaks.Clear();
                    break;
                case "变量":
                case "p":
                    var seen = new HashSet<string>();
                    for (Frame t = f; t != null; t = t.Outer)
                        foreach (var e in t)
                            if (seen.Add(e.Key) && (p.Length == 1 || p[1] == e.Key))
                                Console.Error.WriteLine(e.Key + " = " + Text(e.Value));
                    break;
                default:
                    Console.Error.WriteLine("步入 / 下一步 / 跳出 / 继续 / 断点 文件:行 / 清除 / 栈 / 变量 [名称] / 退出");
                    break;
            }
        }
    }
#endif
}
