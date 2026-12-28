# 在应用里查一张规则表

[借期规则](../../docs/借期.qm)给教师的普通书 60 天，给学生的普通书 30 天，工具书统一 7 天。把它刻印成独立的 DLL 或 Wasm 后，调用方可以在同一进程里连续查表。运行时无需启动契墨或读取源文件。

在仓库根目录用 Windows 开发器执行。下面使用新的文件名，只加载自己构建或已核实来源的制品。DLL 会在调用进程内执行本机代码。

~~~powershell
.\qimo.exe 刻印 docs/借期.qm 借期 借期.dll --严约 docs/借期.qmc
.\qimo.exe 刻印 docs/借期.qm 借期 借期.wasm --严约 docs/借期.qmc
~~~

## 查教师借阅工具书的期限

任选一行。Node.js 的 Wasm 宿主可跨平台运行。其他三行使用 Windows x64，Python 和 Go 仅用各自标准库。Java 使用 JDK 22 及以上的外部函数与内存 API，借助 Gson 解析 JSON。本例验证用的依赖为 `com.google.code.gson:gson:2.13.2`，运行前把环境变量 `GSON_JAR` 设为本机的 JAR 路径。

~~~powershell
node 示例/跨语言嵌入/match.cjs 借期.wasm 1 1
python 示例/跨语言嵌入/match.py 借期.dll 1 1
go run 示例/跨语言嵌入/match_windows_amd64.go 借期.dll 1 1
java --enable-native-access=ALL-UNNAMED --class-path $env:GSON_JAR 示例/跨语言嵌入/Match.java 借期.dll 1 1
~~~

每个示例将同一条记录写到标准输出。

~~~json
{"row":1,"value":"7天","reason":"工具书限借一周"}
~~~

命令行参数依表中声明顺序传入，每项都是有符号 64 位整数的十进制文本。枚举从 0 编号，假为 0、真为 1。借期的第一个参数为学生 0 或教师 1，第二个参数为普通书 0 或工具书 1。输入 `1 0` 得到 60 天。输入 `1 2` 时，底层 `qimo_match` 返回 0，示例报告输入不合法并以非零状态退出。

合法行号从 1 起，查询值与依据都来自元数据的同一行。规则顺序改变时行号也可能改变，业务系统应记录表的版本和实际判定结果。参见[刻印调用协议](../../docs/独立编译.md)。

## 重用已加载的表

[Node.js](match.cjs) 的 `loadTable` 读取 `qimo` 自定义段并实例化一次。库调用可以传枚举名称，也可用 BigInt 直接给出 ABI 整数。用 BigInt 时不要先转成 Number。

~~~js
const {readFileSync} = require('node:fs')
const {loadTable} = require('./示例/跨语言嵌入/match.cjs')
const loan = loadTable(readFileSync('借期.wasm'))
console.log(loan.decide('教师','工具书'))
console.log(loan.decide(0n,0n))
~~~

[Python](match.py) 的 `Table` 保存 DLL 与函数签名。将示例目录加入项目模块路径后，可先调用 `loan = Table("借期.dll")`，再调用 `loan.decide(1, 1)` 和 `loan.decide(0, 0)`。[Go](match_windows_amd64.go) 按 PE 节边界读取 `qimo_meta`，在 `dll.Release()` 前可复用 `match` 和元数据。[Java](Match.java) 用 [`LoadLibraryExW`](https://learn.microsoft.com/windows/win32/api/libloaderapi/nf-libloaderapi-loadlibraryexw) 读取完整的 UTF-16 文件名，依赖只在系统目录搜索。通过 `GetProcAddress` 获取数据和函数符号，在同一 [`Arena`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/lang/foreign/MemorySegment.html) 的生命周期内复用 `Table`，关闭时释放 DLL。若系统代码页不能表示参数，可在示例目录中先编译 `Match.java`，再把 `--dll-stdin` 作为第一个参数，通过 UTF-8 标准输入传一行 DLL 路径。

## 精度与边界

[寄费规则](../精确计费.qm)的书款精度为 2。命令行以分为单位输入，49.98 元写成 4998，49.99 元写成 4999。两次结果分别是 4.50 元和 0.00 元。

~~~powershell
.\qimo.exe 刻印 示例/精确计费.qm 寄费 寄费.wasm
node 示例/跨语言嵌入/match.cjs 寄费.wasm 1 4998
node 示例/跨语言嵌入/match.cjs 寄费.wasm 1 4999
~~~

Node.js 库的 `decide('邮寄','49.98')` 会按列的 `scale` 补齐位数。传入 `'49.999'` 会被拒绝，调用方需先按业务约定处理舍入。宿主只要精确传递已换算的整数，就不会在比较前引入浮点误差。

## 同时核对多个宿主

[验收脚本](../../工具/嵌入验收.cjs)在临时目录重新刻印三张表，并将每种语言拿到的结果与依据同源规则的批量判定逐项比对。还检查错误列数、越界整数、枚举和布尔非法值，以及第 5、6 个参数的传递。第一行运行 Node.js 与 Python，第二行增加 Go 与 Java。

~~~powershell
node 工具/嵌入验收.cjs .\qimo.exe
node 工具/嵌入验收.cjs .\qimo.exe --go go --java java --gson $env:GSON_JAR
~~~
