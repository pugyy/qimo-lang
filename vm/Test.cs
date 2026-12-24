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

partial class VM
{
    L Domain(X x, string t)
    {
        if (x.Op != 8 || (x.Name != "随机" && x.Name != "边界"))
            return (L)Eval(x, globals);
        bool real = t.StartsWith("小数");
        if (x.Name == "边界")
        {
            if (t == "文本")
                return new L
                {
                    "",
                    " ",
                    "a",
                    "契墨",
                    "🌊",
                    "e\u0301",
                    "0",
                    "\n"
                };
            if (t == "布尔")
                return new L
                {
                    false,
                    true
                };
            if (real)
                return new double[]
                {
                    0,
                    1,
                    -1,
                    .5,
                    -.5,
                    double.Epsilon,
                    double.MaxValue,
                    double.MinValue
                }.Select(d => With(d, t)).ToList();
            return new long[]
            {
                0,
                1,
                -1,
                2,
                -2,
                9007199254740991L,
                9007199254740992L,
                9007199254740993L,
                long.MaxValue,
                long.MinValue
            }.Select(j => With(j, t)).ToList();
        }

        long[] a = x.A.Select(z => (long)Raw(Eval(z, globals))).ToArray();
        long lo = a.Length > 2 ? a[2] : -10000, hi = a.Length > 2 ? a[3] : 10000;
        if (lo >= hi || a[1] < 1 || a[1] > 1000000)
            throw new Exception("随机组数或区间无效");
        ulong state = (ulong)a[0];
        Func<ulong> next = () =>
        {
            unchecked
            {
                ulong z = (state += 0x9E3779B97F4A7C15UL);
                z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9UL;
                z = (z ^ (z >> 27)) * 0x94D049BB133111EBUL;
                return z ^ (z >> 31);
            }
        };
        var l = new L();
        string[] letters = Chars("k9测试契墨 词🌊\n");
        for (int i = 0; i < a[1]; i++)
        {
            if (t == "文本")
                l.Add(string.Concat(Enumerable.Range(0, (int)(next() % 18)).Select(j => letters[next() % (ulong)letters.Length])));
            else if (t == "布尔")
                l.Add(next() % 2 == 1);
            else if (real)
                l.Add(With((double)next() / ulong.MaxValue * 20000 - 10000, t));
            else
                l.Add(With(unchecked(lo + (long)(next() % (ulong)(hi - lo))), t));
        }

        return l;
    }

    static string Replay(S d, object[] p)
    {
        return d.Name + "（" + string.Join("，", p.Select(v => v is string || v is L ? Json(v) : Text(v))) + "）";
    }

    static IEnumerable<object> Smaller(object v)
    {
        var n = Raw(v);
        if (n is long && (long)n != 0)
        {
            string u = v is Unit ? ((Unit)v).U : "整数";
            yield return With(0L, u);
            long a = (long)n;
            for (long j = a / 2; j != 0; j /= 2)
                yield return With(a - j, u);
            if (Math.Abs((decimal)a) > 1)
                yield return With(a - Math.Sign(a), u);
        }

        if (n is double && (double)n != 0)
        {
            yield return v is Unit ? With(0.0, ((Unit)v).U) : 0.0;
        }

        if (n is string || n is L)
        {
            var parts = n is L ? (L)n : new L(Chars((string)n));
            for (int j = parts.Count; j > 0; j /= 2)
            {
                var sub = parts.Take(parts.Count - j).ToList();
                yield return n is L ? (object)sub : string.Concat(sub);
            }
        }
    }

    void Probe(S d, object[] p, ref int passed)
    {
        try
        {
            if (Call(d, p, false, true) != skipped)
                passed++;
        }
        catch (Exception ex)
        {
            string original = Replay(d, p);
            int left = 128;
            for (int j = 0; j < p.Length && left > 0; j++)
            {
                bool more = true;
                while (more && left > 0)
                {
                    more = false;
                    var old = p[j];
                    foreach (var item in Smaller(old))
                    {
                        if (--left < 0)
                            break;
                        p[j] = item;
                        try
                        {
                            Call(d, p, false, true);
                        }
                        catch (Exception e)
                        {
                            if (e.Message.Split(new[] { "  " }, StringSplitOptions.None)[0] == ex.Message.Split(new[] { "  " }, StringSplitOptions.None)[0])
                            {
                                more = true;
                                break;
                            }
                        }

                        p[j] = old;
                    }
                }
            }

            throw new Fault(ex.Message + "\n反例重放  " + original + "\n收缩反例  " + Replay(d, p));
        }
    }

    void Tests(S[] suite)
    {
        if (suite.Length == 0)
            throw new Exception("没有测试或穷举用例");
        foreach (var d0 in defs.Values.Where(s => s.Op == 46))
        {
            for (int i = 0; i < d0.Low.Length; i++)
                if (d0.Find(d0.Low[i]) != i || d0.Find(d0.High[i]) != i)
                    throw new Exception("判表分支不符");
            Console.WriteLine("判表「" + d0.Name + "」覆盖 " + d0.Grid.Length + " 个分区，" + d0.Low.Length + " 条规则，无遗漏、无重叠");
        }

        foreach (var d0 in defs.Values.Where(s => s.Op == 45))
        {
            var actions = d0.Edges.Select(e => e[1]).Distinct().ToArray();
            int allowed = 0;
            foreach (var state in d0.Options)
                foreach (var ev in actions)
                {
                    var x = new X
                    {
                        Name = "推进",
                        A = new[]
                        {
                            new X
                            {
                                T = d0.Name
                            }
                        }
                    };
                    var r = (Reply)Builtin(x, new object[] { state, ev });
                    var e = d0.Edges.SingleOrDefault(edge => edge[0] == state && edge[1] == ev);
                    if ((e == null) != (r.Error != null) || e != null && e[2] != Text(r.Value))
                        throw new Exception("流程验证失败");
                    if (e != null)
                        allowed++;
                }

            int n = d0.Options.Length * actions.Length;
            Console.WriteLine("流程「" + d0.Name + "」检查 " + n + " 对状态与动作，允许 " + allowed + "，拒绝 " + (n - allowed));
        }

        foreach (var s in suite)
        {
            if (s.Op == 33)
            {
                try
                {
                    Block(s.Body, new Frame(globals));
                }
                catch (Exception e)
                {
                    throw new Fault(e.Message + "\n重放  测试「" + s.Name + "」");
                }

                Console.WriteLine("通过  " + s.Name);
                continue;
            }

            S d = defs[s.Name];
            bool partition = s.Op == 35;
            L[] sets = partition ? s.Cuts.Select(c => c.Cast<object>().ToList()).ToArray() : s.Pre.Select((x, j) => Domain(x, d.Types[j])).ToArray();
            int total = 1, passed = 0;
            foreach (L set in sets)
            {
                if (set.Count == 0 || set.Count > 1000000 / total)
                    throw new Exception("输入域为空或组合数超过一百万");
                total *= set.Count;
            }

            object[] p = new object[sets.Length];
            for (int i = 0; i < total; i++)
            {
                int q = i;
                for (int j = sets.Length - 1; j >= 0; j--)
                {
                    p[j] = sets[j][q % sets[j].Count];
                    q /= sets[j].Count;
                }

                if (partition)
                {
                    long[] values = p.Cast<long>().ToArray();
                    int row = d.Find(values);
                    for (int j = 0; j < values.Length; j++)
                        if (values[j] < d.Low[row][j] || values[j] > d.High[row][j])
                            throw new Exception("分区命中错误");
                    passed++;
                }
                else
                    Probe(d, p, ref passed);
            }

            if (passed == 0)
                throw new Exception("所有输入均被跳过，没有有效用例");
            Console.WriteLine(partition ? "穷举分区「" + s.Name + "」通过 " + passed + " 个分区" : "穷举「" + s.Name + "」通过 " + passed + " 组，跳过 " + (total - passed) + " 组，共 " + total + " 组");
        }

        Console.WriteLine("测试完成  " + suite.Length + " 项");
    }
}
#endif

