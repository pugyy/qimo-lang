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
    static string[] Chars(string s)
    {
        return characters.GetValue(s, key =>
        {
            var r = new List<string>();
            for (int i = 0; i < key.Length;)
            {
                int n = char.IsSurrogatePair(key, i) ? 2 : 1;
                r.Add(key.Substring(i, n));
                i += n;
            }

            return r.ToArray();
        });
    }

    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<string, string[]> characters = new System.Runtime.CompilerServices.ConditionalWeakTable<string, string[]>();
    static Dictionary<string, string> readings = new Dictionary<string, string>();
    static void LoadWords(byte[] data)
    {
        using (var gz = new System.IO.Compression.GZipStream(new MemoryStream(data), System.IO.Compression.CompressionMode.Decompress))
        using (var r = new StreamReader(gz))
        {
            string s;
            while ((s = r.ReadLine()) != null)
                if (s.Length > 0)
                {
                    int n = char.IsSurrogatePair(s, 0) ? 2 : 1;
                    readings[s.Substring(0, n)] = s.Substring(n);
                }
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int LCMapStringW(int lcid, int mode, string src, int n, [Out] char[] dst, int size);
    static bool Latin(char c)
    {
        return c < 128 && (char.IsLetterOrDigit(c) || c == '_');
    }

    class Trie : Dictionary<char, Trie>
    {
        public bool Word;
        public static Trie Build(L words)
        {
            Trie root = new Trie();
            foreach (string s in words)
            {
                Trie node = root;
                foreach (char ch in s)
                {
                    Trie next;
                    if (!node.TryGetValue(ch, out next))
                    {
                        next = new Trie();
                        node.Add(ch, next);
                    }

                    node = next;
                }

                node.Word = true;
            }

            return root;
        }
    }

    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<L, Trie> tries = new System.Runtime.CompilerServices.ConditionalWeakTable<L, Trie>();
    static L Segment(string s, L words)
    {
        Trie root = words == null ? null : tries.GetValue(words, Trie.Build);
        var result = new L();
        for (int i = 0; i < s.Length;)
        {
            int n = 0;
            Trie cur = root;
            for (int j = i; j < s.Length && cur != null; j++)
            {
                if (!cur.TryGetValue(s[j], out cur))
                    break;
                if (cur.Word)
                    n = j - i + 1;
            }

            if (n == 0)
            {
                if (char.IsWhiteSpace(s[i]))
                {
                    i++;
                    continue;
                }

                n = char.IsSurrogatePair(s, i) ? 2 : 1;
                if (Latin(s[i]))
                    while (i + n < s.Length && Latin(s[i + n]))
                        n++;
            }

            result.Add(s.Substring(i, n));
            i += n;
        }

        return result;
    }

    static L Lines(string s)
    {
        if (s.Length == 0)
            return new L();
        s = s.Replace("\r\n", "\n");
        if (s.EndsWith("\n", StringComparison.Ordinal))
            s = s.Substring(0, s.Length - 1);
        return new L(s.Split('\n'));
    }

    static string Read(string path)
    {
        return utf.GetString(File.ReadAllBytes(path)).TrimStart('\ufeff');
    }

    static bool Save(string path, string s, bool create)
    {
        string tmp = Path.GetFullPath(path) + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var f = new FileStream(tmp, FileMode.CreateNew))
            {
                byte[] data = utf.GetBytes(s);
                f.Write(data, 0, data.Length);
                f.Flush(true);
            }

            if (create || !File.Exists(path))
                File.Move(tmp, path);
            else
                File.Replace(tmp, path, null);
            return true;
        }
        catch (IOException)
        {
            if (create && File.Exists(path))
                throw new Exception("目标已存在 " + path);
            throw;
        }
        finally
        {
            if (File.Exists(tmp))
                File.Delete(tmp);
        }
    }

    static long Integer(string s)
    {
        long n;
        if (!long.TryParse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out n))
            throw new Exception("无法转成整数，需要有效的 64 位整数 " + s);
        return n;
    }

    static long Now()
    {
        return (long)(System.Diagnostics.Stopwatch.GetTimestamp() * (1e9 / System.Diagnostics.Stopwatch.Frequency));
    }

    object Transform(string k, object[] a)
    {
        L input = (L)a[0];
        int n = input.Count;
        if (k == "归并")
        {
            object result = a[1];
            foreach (object item in input)
                result = Call(defs[(string)a[2]], new[] { result, item });
            return result;
        }

        bool fold = k == "并行归并";
        S d = defs[(string)a[fold ? 2 : 1]];
        object[] values = new object[n];
        Exception[] errors = new Exception[n];
        int cap;
        if (!int.TryParse(Environment.GetEnvironmentVariable("QIMO_WORKERS"), out cap) || cap < 1)
            cap = Environment.ProcessorCount;
        int jobs = Math.Min(Math.Min(cap, 64), (n + 511) / 512);
        if (stop == null && k.StartsWith("并行") && n >= 4096 && jobs > 1)
        {
            Parallel.For(0, jobs, new ParallelOptions { MaxDegreeOfParallelism = jobs }, j =>
            {
                var worker = new VM();
                for (int i = (int)((long)n * j / jobs); i < (int)((long)n * (j + 1) / jobs); i++)
                {
                    try
                    {
                        values[i] = worker.Call(d, new[] { input[i] });
                    }
                    catch (Exception ex)
                    {
                        errors[i] = ex;
                        break;
                    }
                }
            });
        }
        else
            for (int i = 0; i < n; i++)
            {
                try
                {
                    values[i] = Call(d, new[] { input[i] });
                }
                catch (Exception ex)
                {
                    errors[i] = ex;
                    break;
                }
            }

        object acc = fold ? a[1] : null;
        for (int i = 0; i < n; i++)
        {
            if (errors[i] != null)
                throw errors[i];
            if (fold)
                acc = Call(defs[(string)a[3]], new[] { acc, values[i] });
        }

        if (fold)
            return acc;
        if (k == "筛选")
            return input.Where((item, i) => (bool)values[i]).ToList();
        return new L(values);
    }

    object Builtin(X x, object[] a)
    {
        string k = x.Name;
        Demand(k);
        if (cancel.CanBeCanceled && effectBits.ContainsKey(k) && (effectBits[k] & 8) != 0)
            throw new Fault("子任务不能操作界面");
        object v = a.Length > 0 ? a[0] : null;
        string s = v as string;
        string b = a.Length > 1 ? a[1] as string : null;
        switch (k)
        {
            case "成功":
                return Success(v);
            case "失败":
                return Fail(s);
            case "内存统计":
                return Stats();
            case "暂停":
                long ms = (long)v;
                if (ms < 0 || ms > 60000)
                    throw new Fault("暂停范围 0..60000 毫秒");
                if (cancel.WaitHandle.WaitOne((int)ms))
                    CheckCancellation();
                return null;
            case "通道":
                return Try(() => Keep(new Mail((long)v)));
            case "通道发送":
                if (!((Mail)v).Messages.TryAdd(b, 5000, cancel))
                    throw new Exception("通道发送超时");
                return null;
            case "通道接收":
                string item;
                if (!((Mail)v).Messages.TryTake(out item, 5000, cancel))
                    throw new Exception("通道已关闭或接收超时");
                return item;
            case "关闭通道":
                ((Mail)v).Messages.CompleteAdding();
                return null;
            case "取消":
                ((Group)v).Stop();
                return null;
            case "等待":
                return ((Task<object>)v).GetAwaiter().GetResult();
            case "输出":
                Console.WriteLine(string.Join(" ", a.Select(Text)));
                return null;
            case "计时":
                return Now();
            case "参数":
                return new L(args);
            case "输入":
                if (cancel.CanBeCanceled)
                    throw new Fault("子任务不能读取交互输入");
                return Console.ReadLine() ?? "";
            case "终止":
                throw new Exception(s);
            case "读取":
                try
                {
                    return Read(s);
                }
                catch (Exception e)
                {
                    throw new Exception("读取失败 " + e.Message);
                }

            case "写入":
                Save(s, b, false);
                return null;
            case "试读":
                return Try(() => Read(s));
            case "试建":
            case "试存":
                return Try(() => Save(s, b, k == "试建"));
            case "存在":
                return File.Exists(s) || Directory.Exists(s);
            case "当前时间":
                return DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            case "数据目录":
                if (s.Length == 0 || s == "." || s == ".." || s.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                    throw new Exception("目录名称无效");
                return Directory.CreateDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Qimo", s)).FullName + Path.DirectorySeparatorChar;
            case "数量":
                return Raw(v);
            case "文本":
                return Text(v);
            case "整数":
                return Integer(s);
            case "试整数":
                return Try(() => Integer(s));
            case "是整数":
                long num;
                return long.TryParse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out num);
            case "小数":
                return s == null ? Real(v) : Finite(double.Parse(s, NumberStyles.Float, CultureInfo.InvariantCulture));
            case "绝对值":
                object raw = Raw(v);
                return With(raw is long ? (object)Math.Abs((long)raw) : Math.Abs((double)raw), x.T);
            case "整除":
                return Binary(k, v, a[1], x.T);
            case "范围":
                long lo = (long)Raw(v), hi = (long)Raw(a[1]);
                if ((decimal)hi - lo > 10000000)
                    throw new Exception("范围过大，请直接遍历");
                L xs = new L();
                for (long i = lo; i < hi; i++)
                    xs.Add(With(i, Inner(x.T)));
                return xs;
            case "分行":
                return Lines(s);
            case "分割":
                return new L(b.Length == 0 ? Chars(s) : s.Split(new[] { b }, StringSplitOptions.None));
            case "拼接":
                return string.Join(b, ((L)v).Cast<string>());
            case "去空白":
                return s.Trim();
            case "替换":
                return b.Length == 0 ? (string)a[2] + string.Join((string)a[2], Chars(s)) + (s.Length > 0 ? (string)a[2] : "") : s.Replace(b, (string)a[2]);
            case "包含":
                return s.Contains(b);
            case "开头":
                return s.StartsWith(b, StringComparison.Ordinal);
            case "结尾":
                return s.EndsWith(b, StringComparison.Ordinal);
            case "大写":
                return s.ToUpperInvariant();
            case "小写":
                return s.ToLowerInvariant();
            case "长度":
                return (long)(s != null ? Chars(s).Length : v is D ? ((D)v).Count : ((L)v).Count);
            case "转拼音":
                var py = new StringBuilder();
                bool last = false;
                foreach (string ch in Chars(s))
                {
                    string word;
                    bool known = readings.TryGetValue(ch, out word);
                    if (known && last)
                        py.Append(' ');
                    py.Append(known ? word : ch);
                    last = known;
                }

                return py.ToString();
            case "转简体":
            case "转繁体":
                if (s == "")
                    return s;
                var zh = new char[s.Length * 2];
                int zlen = LCMapStringW(2052, k == "转简体" ? 0x2000000 : 0x4000000, s, s.Length, zh, zh.Length);
                if (zlen == 0)
                    throw new Exception("转换失败");
                return new string (zh, 0, zlen);
            case "分词":
                return Segment(s, a.Length > 1 ? (L)a[1] : null);
            case "字典":
                return new D();
            case "键集":
                return new L(((D)v).Keys.OrderBy(p => p, Comparer<string>.Create(CompareUnicode)));
            case "取值":
                object o;
                return ((D)v).TryGetValue(b, out o) ? o : a[2];
            case "排序":
                L sorted = new L((L)v);
                sorted.Sort((i, j) => Compare(Raw(i), Raw(j)));
                return sorted;
            case "更新":
                L copy = new L((L)v);
                copy[Index(a[1], copy.Count)] = a[2];
                return copy;
            case "改写":
                var r = (Rec)v;
                var z = new Rec
                {
                    Def = r.Def
                };
                foreach (var p in r)
                    z[p.Key] = p.Value;
                z[b] = a[2];
                return z;
            case "归并":
            case "筛选":
            case "映射":
            case "并行映射":
            case "并行归并":
                return Transform(k, a);
            case "成员":
                return new L(defs[s].Options);
            case "试枚举":
                return defs[s].Options.Contains(b) ? Success(b) : Fail("未知成员 " + b + "，可选 " + string.Join("、", defs[s].Options));
            case "推进":
            case "可做":
            case "已结束":
                S flow = defs[x.A[0].T];
                var choices = flow.Edges.Where(e => e[0] == s);
                if (k == "已结束")
                    return flow.Ends.Contains(s);
                if (k == "可做")
                    return new L(choices.Select(p => p[1]));
                var edge = choices.FirstOrDefault(e => e[1] == b);
                return edge == null ? Fail("状态「" + s + "」不允许「" + b + "」") : Success(edge[2]);
            case "JSON":
                return Json(v);
            case "解码":
                return Try(() => new Decoder(s).Read(Inner(x.T)));
            case "读表":
                return Try(() => ReadTable(s));
            case "制表":
                return Try(() => WriteTable((L)v));
            default:
                if (k == "控件" || k == "面板" || effectBits.ContainsKey(k) && !everyday.Contains(k))
                    return Platform(k, a);
                return Daily(k, a);
        }
    }
}
