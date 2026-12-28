# 在应用里查一张规则表

[借期规则](../../docs/借期.qm)给教师的普通书 60 天，给学生的普通书 30 天，工具书统一 7 天。把它刻印成独立的 DLL 或 Wasm 后，调用方可以在同一进程里连续查表。运行时无需启动契墨或读取源文件。

在仓库根目录执行。Windows 开发器与 Windows x64、Linux x64、Linux ARM64 和 macOS ARM64 随行版均可生成这三种制品。在 Linux、macOS 上用 `./qimo` 替换 `.\qimo.exe`。若已有源码流而无需访问文件，还可以用[独立编译器](../../docs/独立编译.md#从标准输入刻印一张表)。下面使用新的文件名，只加载自己构建或已核实来源的制品。DLL 会在调用进程内执行本机代码。

~~~powershell
.\qimo.exe 刻印 docs/借期.qm 借期 借期.dll --严约 docs/借期.qmc
.\qimo.exe 刻印 docs/借期.qm 借期 借期.wasm --严约 docs/借期.qmc
~~~

## 无需 Windows 运行环境的调用方式

- [离线查表页](浏览器.md)可从[网上打开](https://pugyy.github.io/qimo-lang/rules/)，也可以双击同目录的 `查表.html`。页面和 Node.js 共用 `qimo-rule.js`。选择本地文件前请核实刻印来源。
- [Go 调用库](../../portable/rules)用 wazero 直接加载这些 Wasm 字节。可以传枚举文本或带精度的数字字符串，复用同一个表，按请求限时或取消。下面单文件 Go 命令使用 Windows DLL。

## 查教师借阅工具书的期限

任选一行。Node.js 的 Wasm 宿主可跨平台运行。其他四行使用 Windows x64，Python 和 Go 仅用各自标准库。C# 入口使用 PowerShell 7.2 及以上的 `Add-Type`，无需安装 .NET SDK 或 NuGet 包。Java 使用 JDK 22 及以上的外部函数与内存 API，借助 Gson 解析 JSON。本例验证用的依赖为 `com.google.code.gson:gson:2.13.2`，运行前把环境变量 `GSON_JAR` 设为本机的 JAR 路径。

~~~powershell
node 示例/跨语言嵌入/match.cjs 借期.wasm 1 1
python 示例/跨语言嵌入/match.py 借期.dll 1 1
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 借期.dll 1 1
go run 示例/跨语言嵌入/match_windows_amd64.go 借期.dll 1 1
java --enable-native-access=ALL-UNNAMED --class-path $env:GSON_JAR 示例/跨语言嵌入/Match.java 借期.dll 1 1
~~~

每个示例将同一条记录写到标准输出。

~~~json
{"row":1,"value":"7天","reason":"工具书限借一周"}
~~~

命令行默认依表中声明顺序传入有符号 64 位整数的十进制文本。枚举从 0 编号，假为 0、真为 1。借期的第一个参数为学生 0 或教师 1，第二个参数为普通书 0 或工具书 1。输入 `1 0` 得到 60 天。输入 `1 2` 时，底层 `qimo_match` 返回 0，示例报告输入不合法并以非零状态退出。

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

## 在现有 C# 程序中复用

将 [QimoRuleTable.cs](QimoRuleTable.cs) 加入 Windows x64 的 .NET 6 或更新版本项目。类按表的 1 至 64 个输入生成 Win64 调用签名，要求运行时支持动态代码，Native AOT 环境不适用。下面的两次查询共用一个 DLL 和一份元数据。

~~~csharp
using System;

using var loan = new Qimo.RuleTable("借期.dll");
var first = loan.Decide(1L, 1L);
var next = loan.DecideText("教师", "普通书");
Console.WriteLine($"{first.Row} {first.Value} {first.Reason}"); // 1 7天 工具书限借一周
Console.WriteLine(next.Value); // 60天
~~~

`Decide` 接受已换算的 `long`，`DecideRaw("1", "1")` 从十进制文本读取同一组整数。`DecideText` 按元数据解析枚举名称、布尔“假”或“真”以及不带单位后缀的数字。列数或枚举不符、精度超出约定、整数溢出都会抛出异常。一次输入被拒绝后可继续查询。用 `using` 或 `Dispose()` 释放表，释放后再查询会抛出 `ObjectDisposedException`。

[PowerShell 入口](match.ps1)的 `-Text` 对应 `DecideText`。如有可信发布记录中的 SHA-256，可用 `new Qimo.RuleTable(path, expectedSha256)` 或 `-Sha256` 传入由 64 个十六进制字符组成的摘要，在加载前核对文件。类通过 `LoadLibraryExW` 传递完整 UTF-16 路径，依赖查找限于系统目录。它会核对 PE 类型、导出节和 ABI，不能据此认定未知 DLL 可信。

~~~powershell
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 -Text 借期.dll 教师 工具书
~~~

## 精度与边界

[寄费规则](../精确计费.qm)的书款精度为 2。命令行以分为单位输入，49.98 元写成 4998，49.99 元写成 4999。两次结果分别是 4.50 元和 0.00 元。

~~~powershell
.\qimo.exe 刻印 示例/精确计费.qm 寄费 寄费.wasm
.\qimo.exe 刻印 示例/精确计费.qm 寄费 寄费.dll
node 示例/跨语言嵌入/match.cjs 寄费.wasm 1 4998
node 示例/跨语言嵌入/match.cjs 寄费.wasm 1 4999
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 -Text 寄费.dll 邮寄 "49.98"
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 -Text 寄费.dll 邮寄 "49.99"
~~~

Node.js 库的 `decide('邮寄','49.98')` 会按列的 `scale` 补齐位数。传入 `'49.999'` 会被拒绝，调用方需先按业务约定处理舍入。宿主只要精确传递已换算的整数，就不会在比较前引入浮点误差。

## 同时核对多个宿主

[验收脚本](../../工具/嵌入验收.cjs)在临时目录重新刻印三张表，并将每种语言拿到的结果与依据同源规则的批量判定逐项比对。还检查错误列数、越界整数、枚举和布尔非法值，以及第 5、6 个参数的传递。第一行运行 Node.js 与 Python，第二行增加 C#，第三行同时运行五种宿主。`--pwsh` 另刻印一张有 64 列的表，核对最后一列能否区分 2⁵³ 和 2⁵³ + 1，并检查重复调用、摘要不符、释放和重新加载。

~~~powershell
node 工具/嵌入验收.cjs .\qimo.exe
node 工具/嵌入验收.cjs .\qimo.exe --pwsh pwsh
node 工具/嵌入验收.cjs .\qimo.exe --pwsh pwsh --go go --java java --gson $env:GSON_JAR
~~~
