// Windows x64，.NET 6+。仅加载自己刻印或已核实来源的规则 DLL。
#nullable enable
using System;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Reflection.Emit;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Qimo
{
    public sealed class Decision
    {
        public int Row { get; }
        public string Value { get; }
        public string Reason { get; }

        internal Decision(int row, string value, string reason)
        {
            Row = row;
            Value = value;
            Reason = reason;
        }
    }

    public sealed class RuleTable : IDisposable
    {
        private sealed class Module : SafeHandleZeroOrMinusOneIsInvalid
        {
            public Module() : base(true) { }
            protected override bool ReleaseHandle() => FreeLibrary(handle);
        }

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern Module LoadLibraryExW(string file, IntPtr reserved, uint flags);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr GetProcAddress(Module module, string name);

        [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        [DllImport("kernel32.dll", ExactSpelling = true)]
        private static extern bool FreeLibrary(IntPtr module);

        private delegate int Match(long[] cells, IntPtr function);
        private readonly Module module;
        private readonly IntPtr entry;
        private readonly Match match;
        private readonly (string[] Items, int? Scale)[] inputs;
        private readonly Decision[] rows;

        public string Name { get; }
        public int InputCount => inputs.Length;
        public string OutputType { get; }
        public int? OutputScale { get; }

        public RuleTable(string file) : this(file, null) { }

        public RuleTable(string file, string? expectedSha256)
        {
            if (!OperatingSystem.IsWindows() || RuntimeInformation.ProcessArchitecture != Architecture.X64)
                throw new PlatformNotSupportedException("请使用 Windows x64 .NET 进程");
            var path = Path.GetFullPath(file);
            if (!string.Equals(Path.GetExtension(path), ".dll", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("请指定刻印的 DLL");

            // 同一个只读文件句柄贯穿校验和加载。预期摘要应取自可信的发布记录。
            using var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (expectedSha256 != null)
            {
                using var hash = SHA256.Create();
                string actual = Convert.ToHexString(hash.ComputeHash(stream));
                if (!string.Equals(actual, expectedSha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("刻印 DLL 的 SHA-256 摘要不符");
                stream.Position = 0;
            }
            using var image = new PEReader(stream);
            var headers = image.PEHeaders;
            var pe = headers.PEHeader;
            if (headers.CoffHeader.Machine != Machine.Amd64 ||
                (headers.CoffHeader.Characteristics & Characteristics.Dll) == 0 ||
                pe == null || pe.Magic != PEMagic.PE32Plus || pe.AddressOfEntryPoint != 0 ||
                pe.ImportTableDirectory.Size != 0 || pe.DelayImportTableDirectory.Size != 0 ||
                pe.ThreadLocalStorageTableDirectory.Size != 0 || pe.CorHeaderTableDirectory.Size != 0)
                throw new InvalidDataException("需要无入口、无导入的 Windows x64 刻印 DLL");

            const uint LoadLibrarySearchSystem32 = 0x800;
            module = LoadLibraryExW(path, IntPtr.Zero, LoadLibrarySearchSystem32);
            if (module.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                // qimo_meta 是数据符号，直接用 RVA 在只读节内找 UTF-8 JSON 的终止零。
                int rva = Symbol(headers, "qimo_meta", false, out _);
                Symbol(headers, "qimo_match", true, out entry);
                var data = image.GetSectionData(rva).GetReader();
                int size = data.IndexOf(0);
                if (size < 1) throw new InvalidDataException("刻印元数据缺少终止符");
                using var doc = JsonDocument.Parse(data.ReadBytes(size));
                var meta = doc.RootElement;
                if (meta.GetProperty("abi").GetInt32() != 1)
                    throw new InvalidDataException("不支持的刻印 ABI");
                Name = Text(meta, "name");
                OutputType = Text(meta, "output");
                OutputScale = Scale(meta, "outputScale");
                var columns = meta.GetProperty("inputs");
                int count = columns.GetArrayLength();
                if (count < 1 || count > 64) throw new InvalidDataException("规则需要 1 至 64 个参数");
                inputs = new (string[], int?)[count];
                for (int i = 0; i < count; i++)
                {
                    var items = columns[i].GetProperty("items");
                    var values = new string[items.GetArrayLength()];
                    for (int j = 0; j < values.Length; j++)
                        values[j] = items[j].GetString() ?? throw new InvalidDataException("枚举项无效");
                    inputs[i] = (values, Scale(columns[i], "scale"));
                }
                var lines = meta.GetProperty("rows");
                rows = new Decision[lines.GetArrayLength()];
                if (rows.Length == 0) throw new InvalidDataException("规则表没有行");
                for (int i = 0; i < rows.Length; i++)
                    rows[i] = new Decision(i + 1, Text(lines[i], "value"), Text(lines[i], "reason"));
                match = Bind(count);
            }
            catch
            {
                module.Dispose();
                throw;
            }
        }

        private int Symbol(PEHeaders headers, string name, bool code, out IntPtr address)
        {
            address = GetProcAddress(module, name);
            if (address == IntPtr.Zero) throw new InvalidDataException("缺少导出符号 " + name);
            long rva = address.ToInt64() - module.DangerousGetHandle().ToInt64();
            foreach (var section in headers.SectionHeaders)
            {
                long offset = rva - section.VirtualAddress;
                if (offset < 0 || offset >= Math.Min(section.VirtualSize, section.SizeOfRawData)) continue;
                var flags = section.SectionCharacteristics;
                if ((flags & SectionCharacteristics.MemRead) != 0 &&
                    (flags & SectionCharacteristics.MemWrite) == 0 &&
                    ((flags & SectionCharacteristics.MemExecute) != 0) == code)
                    return checked((int)rva);
            }
            throw new InvalidDataException("刻印符号不在预期的 PE 节中 " + name);
        }

        private static string Text(JsonElement item, string key) =>
            item.GetProperty(key).GetString() ?? throw new InvalidDataException("无效文本 " + key);

        private static int? Scale(JsonElement item, string key)
        {
            if (!item.TryGetProperty(key, out var property)) return null;
            int scale = property.GetInt32();
            if (scale < 0 || scale > 18) throw new InvalidDataException("定点精度须在 0 至 18 之间");
            return scale;
        }

        // 为实际列数生成一次调用。让 CLR 按 Win64 ABI 安排寄存器和栈上的全部 Int64。
        private static Match Bind(int count)
        {
            var method = new DynamicMethod("qimo_match", typeof(int), new[] { typeof(long[]), typeof(IntPtr) });
            var il = method.GetILGenerator();
            var types = new Type[count];
            for (int i = 0; i < count; i++)
            {
                types[i] = typeof(long);
                il.Emit(OpCodes.Ldarg_0);
                il.Emit(OpCodes.Ldc_I4, i);
                il.Emit(OpCodes.Ldelem_I8);
            }
            il.Emit(OpCodes.Ldarg_1);
            il.EmitCalli(OpCodes.Calli, CallingConvention.Winapi, typeof(int), types);
            il.Emit(OpCodes.Ret);
            return (Match)method.CreateDelegate(typeof(Match));
        }

        private void CheckCount(Array cells)
        {
            if (cells == null || cells.Length != InputCount) throw new ArgumentException("参数个数不匹配");
        }

        public Decision Decide(params long[] cells)
        {
            // 与释放使用同一把锁，避免调用中途卸载本机代码。
            lock (module)
            {
                if (module.IsClosed) throw new ObjectDisposedException(nameof(RuleTable));
                CheckCount(cells);
                int row = match(cells, entry);
                if (row == 0) throw new ArgumentException("输入不合法");
                if (row < 1 || row > rows.Length) throw new InvalidDataException("行号超出元数据");
                return rows[row - 1];
            }
        }

        private static long Integer(string text)
        {
            if (text == null || !Regex.IsMatch(text, @"\A-?[0-9]+\z"))
                throw new FormatException("需要十进制整数");
            if (!long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long value))
                throw new OverflowException("需要有符号 64 位十进制整数");
            return value;
        }

        public Decision DecideRaw(params string[] ticks)
        {
            CheckCount(ticks);
            return Decide(Array.ConvertAll(ticks, Integer));
        }

        public Decision DecideText(params string[] cells)
        {
            CheckCount(cells);
            var ticks = new long[InputCount];
            for (int i = 0; i < ticks.Length; i++)
            {
                var (items, scale) = inputs[i];
                var text = cells[i] ?? throw new ArgumentNullException(nameof(cells));
                if (items.Length != 0)
                {
                    ticks[i] = Array.IndexOf(items, text);
                    if (ticks[i] < 0) throw new ArgumentException("枚举值不存在");
                }
                else if (scale.HasValue)
                {
                    // 直接拼接十进制刻度，保留负零点几的符号，不做舍入或浮点转换。
                    if (!Regex.IsMatch(text, @"\A-?[0-9]+(?:\.[0-9]+)?\z"))
                        throw new FormatException("需要十进制定点文本");
                    int dot = text.IndexOf('.');
                    int digits = dot < 0 ? 0 : text.Length - dot - 1;
                    if (digits > scale.Value) throw new FormatException("超过定点精度");
                    ticks[i] = Integer(text.Replace(".", "") + new string('0', scale.Value - digits));
                }
                else ticks[i] = Integer(text);
            }
            return Decide(ticks);
        }

        public void Dispose()
        {
            lock (module) module.Dispose();
        }
    }
}
