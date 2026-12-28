// JDK 22+ FFM 直接调用受信任的 Win64 刻印表，Gson 负责读取 qimo_meta。
import com.google.gson.Gson;
import com.google.gson.JsonObject;
import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public final class Match {
    record Row(String value, String reason) {}
    record Meta(int abi, List<JsonObject> inputs, List<Row> rows) {}
    record Answer(int row, String value, String reason) {}

    // 让 Windows 用 UTF-16 解析完整路径，避免本地代码页改变文件名。
    // 只加载自己生成、核对过的表。依赖库的搜索范围限制在 System32。
    static final class WinLibrary {
        private static final Linker LINKER = Linker.nativeLinker();
        private static final SymbolLookup KERNEL = SymbolLookup.libraryLookup("kernel32.dll", Arena.global());
        private static MethodHandle api(String name, MemoryLayout result, MemoryLayout... args) {
            return LINKER.downcallHandle(KERNEL.find(name).orElseThrow(), FunctionDescriptor.of(result, args));
        }
        private static final MethodHandle LOAD = api("LoadLibraryExW", ValueLayout.ADDRESS,
                ValueLayout.ADDRESS, ValueLayout.ADDRESS, ValueLayout.JAVA_INT);
        private static final MethodHandle FIND = api("GetProcAddress", ValueLayout.ADDRESS,
                ValueLayout.ADDRESS, ValueLayout.ADDRESS);
        private static final MethodHandle FREE = api("FreeLibrary", ValueLayout.JAVA_INT, ValueLayout.ADDRESS);
        private final Arena lifetime;
        private final MemorySegment module;

        WinLibrary(Path file, Arena lifetime) throws Throwable {
            this.lifetime = lifetime;
            int searchSystem32 = 0x800;
            var name = lifetime.allocateFrom(ValueLayout.JAVA_CHAR, (file.toString() + "\0").toCharArray());
            var handle = (MemorySegment) LOAD.invokeExact(name, MemorySegment.NULL, searchSystem32);
            if (handle.address() == 0) throw new IllegalArgumentException("无法打开刻印文件 " + file);
            module = handle.reinterpret(lifetime, WinLibrary::release);
        }

        private static void release(MemorySegment handle) {
            try {
                int result = (int) FREE.invokeExact(handle);
                if (result == 0) throw new IllegalStateException("无法释放刻印文件");
            } catch (Throwable t) {
                throw new IllegalStateException(t);
            }
        }

        MemorySegment require(String name) throws Throwable {
            var address = (MemorySegment) FIND.invokeExact(module, lifetime.allocateFrom(name));
            if (address.address() == 0) throw new IllegalArgumentException("刻印文件缺少 " + name);
            return address.reinterpret(lifetime, null);
        }
    }

    static final class Table {
        private final Meta meta;
        private final MethodHandle match;

        Table(Path file, Arena lifetime) throws Throwable {
            var library = new WinLibrary(file, lifetime);
            // 数据符号本身指向以零结尾的 UTF-8，其地址不用再解引用一次。
            var data = library.require("qimo_meta").reinterpret(Files.size(file));
            meta = new Gson().fromJson(data.getString(0, StandardCharsets.UTF_8), Meta.class);
            if (meta.abi() != 1 || meta.inputs() == null || meta.rows() == null)
                throw new IllegalArgumentException("刻印元数据无效或 ABI 不符");
            var params = new MemoryLayout[meta.inputs().size()];
            Arrays.fill(params, ValueLayout.JAVA_LONG);
            match = Linker.nativeLinker().downcallHandle(library.require("qimo_match"),
                    FunctionDescriptor.of(ValueLayout.JAVA_INT, params));
        }

        Answer decide(List<Long> cells) throws Throwable {
            if (cells.size() != meta.inputs().size())
                throw new IllegalArgumentException("参数个数不匹配");
            int row = (int) match.invokeWithArguments(cells);
            if (row == 0) throw new IllegalArgumentException("输入不合法");
            if (row < 1 || row > meta.rows().size())
                throw new IllegalStateException("行号超出元数据");
            Row data = meta.rows().get(row - 1);
            return new Answer(row, data.value(), data.reason());
        }
    }

    public static void main(String[] args) throws Throwable {
        try (var lifetime = Arena.ofConfined()) {
            if (args.length == 0) throw new IllegalArgumentException("请给出表的 DLL 路径和刻度值");
            String file = args[0];
            if ("--dll-stdin".equals(file)) {
                // Windows 启动器按本地代码页处理参数时，可通过 UTF-8 标准输入传送完整路径。
                file = new java.io.BufferedReader(new java.io.InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine();
                if (file == null || file.isBlank()) throw new IllegalArgumentException("缺少表的 DLL 路径");
            }
            var table = new Table(Path.of(file).toRealPath(), lifetime);
            var cells = new ArrayList<Long>();
            for (int i = 1; i < args.length; i++) {
                if (!args[i].matches("-?[0-9]+")) throw new IllegalArgumentException("需要十进制整数");
                try {
                    cells.add(Long.parseLong(args[i]));
                } catch (NumberFormatException ex) {
                    throw new IllegalArgumentException("需要有符号 64 位十进制整数", ex);
                }
            }
            String json = new Gson().toJson(table.decide(cells));
            System.out.write((json + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (IllegalArgumentException ex) {
            System.err.write((ex.getMessage() + "\n").getBytes(StandardCharsets.UTF_8));
            System.exit(1);
        }
    }
}
