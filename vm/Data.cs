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
    static string Quote(string s)
    {
        var r = new StringBuilder("\"");
        foreach (char c in s)
        {
            switch (c)
            {
                case '"':
                    r.Append("\\\"");
                    break;
                case '\\':
                    r.Append("\\\\");
                    break;
                case '\r':
                    r.Append("\\r");
                    break;
                case '\n':
                    r.Append("\\n");
                    break;
                case '\t':
                    r.Append("\\t");
                    break;
                default:
                    if (c < 32 || c == '<' || c == '>' || c == '&' || c == '\u2028' || c == '\u2029')
                        r.Append("\\u" + ((int)c).ToString("x4"));
                    else
                        r.Append(c);
                    break;
            }
        }

        return r.Append('"').ToString();
    }

    static string Json(object v)
    {
        if (v == null)
            return "null";
        if (v is string)
            return Quote((string)v);
        if (v is bool)
            return (bool)v ? "true" : "false";
        if (v is D)
        {
            var d = (D)v;
            IEnumerable<string> keys = v is Rec ? (IEnumerable<string>)((Rec)v).Def.Keys : d.Keys.OrderBy(t => t, StringComparer.Ordinal);
            return "{" + string.Join(",", keys.Select(key => Quote(key) + ": " + Json(d[key]))) + "}";
        }

        if (v is L)
            return "[" + string.Join(",", ((L)v).Select(Json)) + "]";
        if (v is Unit || v is long || v is double)
            return Text(Raw(v));
        throw new Exception("不能编码为 JSON");
    }

    // 类型驱动解析，不激活用户提供的 CLR 类型。禁止重复字段和额外根值。
    sealed class Decoder
    {
        readonly string s;
        int i;
        public Decoder(string text)
        {
            s = text;
        }

        void Space()
        {
            while (i < s.Length && " \r\n\t".IndexOf(s[i]) >= 0)
                i++;
        }

        bool Eat(char c)
        {
            Space();
            if (i >= s.Length || s[i] != c)
                return false;
            i++;
            return true;
        }

        void Want(char c)
        {
            if (!Eat(c))
                throw new Exception("JSON 第 " + i + " 位需要 " + c);
        }

        string StringValue()
        {
            Want('"');
            int start = i;
            while (i < s.Length && s[i] >= 32 && s[i] != '\\' && !char.IsSurrogate(s[i]))
            {
                if (s[i] == '"')
                {
                    string plain = s.Substring(start, i - start);
                    i++;
                    return plain;
                }

                i++;
            }

            i = start;
            var b = new StringBuilder();
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '"')
                {
                    string v = b.ToString();
                    utf.GetByteCount(v);
                    return v;
                }

                if (c < 32)
                    break;
                if (c == '\\')
                {
                    char ch = s[i++];
                    if (ch == 'u')
                    {
                        c = (char)ushort.Parse(s.Substring(i, 4), NumberStyles.AllowHexSpecifier);
                        i += 4;
                    }
                    else
                    {
                        int j = "\"\\/bfnrt".IndexOf(ch);
                        if (j < 0)
                            break;
                        c = "\"\\/\b\f\n\r\t"[j];
                    }
                }

                b.Append(c);
            }

            throw new Exception("JSON 字符串无效");
        }

        public object Read(string t)
        {
            var v = Value(t, 0);
            Space();
            if (i != s.Length)
                throw new Exception("多余的 JSON 内容");
            return v;
        }

        object Value(string t, int depth)
        {
            if (depth > 96)
                throw new Exception("JSON 嵌套过深");
            Space();
            S def;
            defs.TryGetValue(t, out def);
            if (t == "文本")
                return StringValue();
            if (t == "布尔")
            {
                if (string.CompareOrdinal(s, i, "true", 0, 4) == 0)
                {
                    i += 4;
                    return true;
                }

                if (string.CompareOrdinal(s, i, "false", 0, 5) == 0)
                {
                    i += 5;
                    return false;
                }

                throw new Exception("需要布尔");
            }

            if (t.StartsWith("列表["))
            {
                var list = new L();
                Want('[');
                if (!Eat(']'))
                {
                    do
                    {
                        list.Add(Value(Inner(t), depth + 1));
                    }
                    while (Eat(','));
                    Want(']');
                }

                return list;
            }

            if (t.StartsWith("字典[") || def != null && def.Op == 42)
            {
                bool rec = def != null;
                D d = rec ? new Rec
                {
                    Def = def
                }

                : new D();
                Want('{');
                if (!Eat('}'))
                {
                    do
                    {
                        string k = StringValue();
                        Want(':');
                        int j = rec ? Array.IndexOf(def.Keys, k) : 0;
                        if (j < 0 || d.ContainsKey(k))
                            throw new Exception("多余或重复字段 " + k);
                        d.Add(k, Value(rec ? def.Types[j] : Inner(t), depth + 1));
                    }
                    while (Eat(','));
                    Want('}');
                }

                if (rec && d.Count != def.Keys.Length)
                    throw new Exception("缺少字段");
                return d;
            }

            if (def != null && (def.Op == 44 || def.Op == 45))
            {
                string name = StringValue();
                if (!def.Options.Contains(name))
                    throw new Exception("未知成员 " + name);
                return name;
            }

            int start = i;
            while (i < s.Length && "0123456789.eE+-".IndexOf(s[i]) >= 0)
                i++;
            string token = s.Substring(start, i - start);
            if (!System.Text.RegularExpressions.Regex.IsMatch(token, @"^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?$"))
                throw new Exception("无效数字");
            return With(t.StartsWith("小数") ? (object)Finite(double.Parse(token)) : Integer(token), t);
        }
    }

    static L ReadTable(string raw)
    {
        string s = raw.TrimStart('\ufeff').Replace("\r\n", "\n");
        var rows = new L();
        int n = -1, i = 0;
        while (i < s.Length)
        {
            if (s[i] == '\n')
            {
                i++;
                continue;
            }

            var r = new L();
            for (;;)
            {
                StringBuilder b = new StringBuilder();
                if (i < s.Length && s[i] == '"')
                {
                    i++;
                    for (;;)
                    {
                        if (i == s.Length)
                            throw new Exception("CSV 引号未闭合");
                        if (s[i] == '"')
                        {
                            i++;
                            if (i == s.Length || s[i] != '"')
                                break;
                        }

                        b.Append(s[i++]);
                    }
                }
                else
                {
                    while (i < s.Length && s[i] != ',' && s[i] != '\n')
                    {
                        if (s[i] == '"')
                            throw new Exception("CSV 引号错误");
                        b.Append(s[i++]);
                    }
                }

                r.Add(b.ToString());
                if (i == s.Length)
                    break;
                char sep = s[i++];
                if (sep == '\n')
                    break;
                if (sep != ',')
                    throw new Exception("CSV 分隔错误");
            }

            if (n >= 0 && n != r.Count)
                throw new Exception("CSV 第 " + (rows.Count + 1) + " 行列数不符");
            n = r.Count;
            rows.Add(r);
        }

        return rows;
    }

    static string WriteTable(L rows)
    {
        var b = new StringBuilder();
        foreach (L row in rows)
        {
            if (row.Count == 0 || row.Count != ((L)rows[0]).Count)
                throw new Exception("列数不符");
            b.AppendLine(string.Join(",", row.Cast<string>().Select(s => s.IndexOfAny(new[] { ',', '\r', '\n', '"' }) >= 0 || s.Length == 0 && row.Count == 1 || s.Length > 0 && char.IsWhiteSpace(s[0]) ? "\"" + s.Replace("\"", "\"\"") + "\"" : s)));
        }

        return b.ToString().Replace("\r\n", "\n");
    }
}
