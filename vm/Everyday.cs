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
using System.Text.RegularExpressions;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Diagnostics;

partial class VM
{
    static readonly HashSet<string> everyday = new HashSet<string>("列目录 建目录 临时文件 改名 写字节 读工作簿 写工作簿 合并工作簿 删除文件 时间戳 运行工具".Split(' '));
    static string HexDigest(string text, string key)
    {
        using (HashAlgorithm hash = key == null ? (HashAlgorithm)SHA256.Create() : new HMACSHA256(utf.GetBytes(key)))
        {
            return BitConverter.ToString(hash.ComputeHash(utf.GetBytes(text))).Replace("-", "").ToLowerInvariant();
        }
    }

    static string GzipText(string text, bool unpack)
    {
        const int limit = 8 * 1024 * 1024;
        using (var buf = new MemoryStream())
        {
            if (!unpack)
            {
                if (utf.GetByteCount(text) > limit)
                    throw new Exception("压缩内容上限为 8 MiB");
                using (var zip = new GZipStream(buf, CompressionMode.Compress, true))
                {
                    byte[] data = utf.GetBytes(text);
                    zip.Write(data, 0, data.Length);
                }

                return Convert.ToBase64String(buf.ToArray());
            }

            if (text.Length > 12 * 1024 * 1024)
                throw new Exception("压缩输入超过上限");
            byte[] input = Convert.FromBase64String(text);
            if (input.Length < 18 || input[0] != 31 || input[1] != 139 || input[2] != 8)
                throw new Exception("需要 GZip 数据");
            using (var zip = new GZipStream(new MemoryStream(input), CompressionMode.Decompress))
            {
                byte[] part = new byte[8192];
                int n;
                while ((n = zip.Read(part, 0, part.Length)) > 0)
                {
                    if (n > limit - buf.Length)
                        throw new Exception("解压结果超过 8 MiB");
                    buf.Write(part, 0, n);
                }
            }

            if (BitConverter.ToUInt32(input, input.Length - 4) != buf.Length)
                throw new Exception("压缩数据长度不符");
            return utf.GetString(buf.ToArray());
        }
    }

    static string QuoteArg(string s)
    {
        if (s.IndexOf('\0') >= 0)
            throw new Exception("参数不能包含空字符");
        var b = new StringBuilder("\"");
        int slash = 0;
        foreach (char c in s)
        {
            if (c == '\\')
            {
                slash++;
                continue;
            }

            b.Append('\\', c == '"' ? 2 * slash + 1 : slash).Append(c);
            slash = 0;
        }

        return b.Append('\\', 2 * slash).Append('"').ToString();
    }

    static string Tool(string path, L args)
    {
        string allow = Environment.GetEnvironmentVariable("QIMO_TOOLS") ?? "";
        var cmp = Path.DirectorySeparatorChar == '\\' ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        if (!cmp.Equals(path, Path.GetFullPath(path)) || !allow.Split(Path.PathSeparator).Contains(path, cmp))
            throw new Exception("请在 QIMO_TOOLS 中明确允许工具绝对路径");
        if (Path.DirectorySeparatorChar == '\\' && !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new Exception("只允许 exe 工具");
        var start = new ProcessStartInfo(path, string.Join(" ", args.Cast<string>().Select(QuoteArg)))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        using (var child = Process.Start(start))
        {
            child.StandardInput.Close();
            var output = Task.Run(() => ReadBounded(child.StandardOutput));
            var errors = Task.Run(() => ReadBounded(child.StandardError));
            if (!child.WaitForExit(10000))
            {
                try
                {
                    child.Kill();
                }
                catch (InvalidOperationException)
                {
                }

                throw new Exception("工具超过 10 秒");
            }

            if (!Task.WaitAll(new Task[] { output, errors }, 2000))
                throw new Exception("工具输出未结束");
            if (child.ExitCode != 0)
                throw new Exception("工具退出码 " + child.ExitCode + " " + errors.Result);
            return output.Result;
        }
    }

    static string ReadBounded(StreamReader reader)
    {
        var b = new StringBuilder();
        char[] chars = new char[4096];
        int n;
        bool truncated = false;
        while ((n = reader.Read(chars, 0, chars.Length)) != 0)
        {
            if (n + b.Length <= 1048576 && !truncated)
                b.Append(chars, 0, n);
            else
                truncated = true;
        }

        if (truncated)
            throw new Exception("工具输出超过 1048576 字符");
        return b.ToString();
    }

    static object Daily(string k, object[] a)
    {
        var s = a.Length > 0 ? a[0] as string : null;
        var b = a.Length > 1 ? a[1] as string : null;
        switch (k)
        {
            case "读工作簿":return Try(()=>ReadWorkbook(s));
            case "合并工作簿":return Try(()=>MergeBooks((L)a[0]));
            case "写工作簿":return Try(()=>WriteWorkbook(s,(L)a[1]));
            case "分组汇总":return Try(()=>Summarize(a));
            case "解析金额":return Try(()=>Money(s));
            case "人民币":return ((long)a[0]/100m).ToString("0.00",CultureInfo.InvariantCulture)+"元";
            case "折后分":return Discount((long)a[0],(long)a[1]);
            case "换算时间":case "换算距离":return ConvertScale(k,(long)a[0],b,(string)a[2]);
            case "中文日期":return DateTimeOffset.FromUnixTimeSeconds((long)a[0]).UtcDateTime.ToString("yyyy年M月d日",CultureInfo.InvariantCulture);
            case "日期加天":return DateTimeOffset.FromUnixTimeSeconds((long)a[0]).AddDays((long)a[1]).ToUnixTimeSeconds();
            case "十六编码":return BitConverter.ToString(utf.GetBytes(s)).Replace("-","");
 case "截取":var cells=Chars(s);long pos=(long)a[1],nchars=(long)a[2];if(pos<0||nchars<0||pos>cells.Length||nchars>cells.Length-pos)throw new Exception("截取越界 [E110]");return string.Join("",cells,(int)pos,(int)nchars);
 case "写字节":{
 if((b.Length&1)!=0)throw new Exception("十六进制需要偶数位");
 var buf=new byte[b.Length/2]; for(int j=0;j<buf.Length;j++)buf[j]=byte.Parse(b.Substring(2*j,2),NumberStyles.AllowHexSpecifier);
 using(var file=new FileStream(s,FileMode.CreateNew,FileAccess.Write)){file.Write(buf,0,buf.Length);}
 return null;}
 case "列目录":
                return Try(() => new L(Directory.GetFileSystemEntries(s).Select(p => Path.GetFileName(p)).OrderBy(p => p, StringComparer.Ordinal)));
            case "建目录":
                return Try(() => Directory.CreateDirectory(s).FullName);
            case "临时文件":
                return Try(() => Path.GetTempFileName());
            case "改名":
                return Try(() =>
                {
                    File.Move(s, b);
                    return true;
                });
            case "删除文件":
                return Try(() =>
                {
                    if (!File.Exists(s))
                        throw new Exception("文件不存在");
                    File.Delete(s);
                    return true;
                });
            case "合并路径":
                return Path.Combine(s, b);
            case "时间戳":
                return DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            case "日期格式":
                return Try(() => DateTimeOffset.FromUnixTimeSeconds((long)a[0]).UtcDateTime.ToString(b, CultureInfo.InvariantCulture));
            case "解析日期":
                return Try(() => DateTimeOffset.ParseExact(s, b, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal).ToUnixTimeSeconds());
            case "正则匹配":
                return Try(() => new Regex(b, RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(300)).IsMatch(s));
            case "正则查找":
                return Try(() =>
                {
                    var output = new L();
                    var exp = new Regex(b, RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(300));
                    foreach (Match m in exp.Matches(s))
                    {
                        if (output.Count >= 100000)
                            throw new Exception("匹配数量过多");
                        output.Add(m.Value);
                    }

                    return output;
                });
            case "正则替换":
                return Try(() => new Regex(b, RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(300)).Replace(s, (string)a[2]));
            case "SHA256":
                return HexDigest(s, null);
            case "HMAC256":
                return HexDigest(s, b);
            case "压缩文本":
            case "解压文本":
                return Try(() => GzipText(s, k == "解压文本"));
            case "运行工具":
                return Try(() => Tool(s, (L)a[1]));
            default:
                throw new Fault("未知内置调用 " + k);
        }
    }
}
