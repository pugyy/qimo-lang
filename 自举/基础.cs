using System;
using System.Text;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Globalization;

partial class Q
{
    static List<string> args;
    static void Start(string[] a)
    {
        args = a.ToList();
        CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
        Console.OutputEncoding = new UTF8Encoding(false);
    }

    static List<string> q参数()
    {
        return args;
    }

    static void q追加(List<string> a, string b)
    {
        a.Add(b);
    }

    static long q长度(List<string> a)
    {
        return a.Count;
    }

    static long q长度(string a)
    {
        return a.EnumerateRunes().Count();
    }

    static bool q包含(string a, string b)
    {
        return a.Contains(b);
    }

    static bool q开头(string a, string b)
    {
        return a.StartsWith(b, StringComparison.Ordinal);
    }

    static bool q是整数(string a)
    {
        return long.TryParse(a, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out _);
    }

    static long q整数(string a)
    {
        return long.Parse(a, NumberStyles.AllowLeadingSign);
    }

    static string q文本(long n)
    {
        return n.ToString();
    }

    static List<string> q分行(string s)
    {
        if (s == "")
            return new();
        s = s.Replace("\r\n", "\n");
        return (s.EndsWith('\n') ? s[..^1] : s).Split('\n').ToList();
    }

    static List<string> q分割(string a, string b)
    {
        return b == "" ? a.EnumerateRunes().Select(r => r.ToString()).ToList() : a.Split(b).ToList();
    }

    static string q拼接(List<string> a, string b)
    {
        return string.Join(b, a);
    }

    static string q读取(string a)
    {
        return File.ReadAllText(a, new UTF8Encoding(false, true));
    }

    static void q写入(string a, string b)
    {
        File.WriteAllText(a, b, new UTF8Encoding(false));
    }

    static void q输出(params object[] a)
    {
        Console.WriteLine(string.Join(" ", a.Select(x => x is bool b ? (b ? "真" : "假") : x.ToString())));
    }
}
