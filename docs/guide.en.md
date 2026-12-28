# Run a Qimo project and embed a business rule

**Windows x64 · V1.0.0+build.20261228**

Start with a shelf of ten books. Check how many remain after a loan, review a change to the lending policy, then call the approved table from Node.js, Python, Go, C# or Java. The source keywords and command names stay in Chinese. The examples below explain them as you use them.

For the exact rules behind these examples, see the [English language specification](spec.en.md). It covers numeric precision, evaluation order, contract failures, rule changes and the limits of each execution target.

To find the Chinese name for an operation, search the [standard library](reference.en.md) or [extension packages](extensions.en.md). The [command reference](commands.en.md) shows which commands also run on Linux and macOS. Try `qimo 说明 分摊 --en` for a translation of one built-in, `qimo 帮助 变更 --en` for the change report command, or `qimo 语言服务 --en` for editor support.

For a single portable binary, start with the [Linux and macOS walkthrough](../README.en.md#start-on-linux-or-macos). All four portable hosts support the same project templates, including `规则`, and can create, install and list single-file packages. On Windows, use the native kit to build a window or debug a program.

Use the [full Windows kit](../README.en.md#run-it-locally), or a matching checkout and a verified native `qimo.exe`. Run PowerShell from the directory containing `qimo.exe`, `docs` and `示例` (examples). Keep the same shell open. The first command should report `version` **1.0.0**, `build` **20261228** and `target` **windows-x64**. Compare `toolSHA256` with the [verification record](验证.md).

~~~powershell
.\qimo.exe 版本 --json
$out = Join-Path ([IO.Path]::GetTempPath()) ("qimo-guide-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $out | Out-Null
$out
~~~

Each run of this setup creates a fresh output folder. Qimo expects new names for build products. Save any source files you create as UTF-8.

## Check a loan

Open [借书.qm](借书.qm) (borrow a book). Its first ten lines are enough to run the example.

~~~qm
单位 册

函数 借出（库存：册，借阅：册） → 册
    要求 借阅 > 0册 且 借阅 ≤ 库存
    保证 结果 + 借阅 == 库存
{
    返回 库存 - 借阅
}

输出（借出（10册，3册））
~~~

| Source | How to read it |
|---|---|
| `单位 册` | Declare a unit for counting copies of a book. |
| `函数 借出（库存：册，借阅：册） → 册` | Define a function that takes stock and the quantity borrowed, both in copies, and returns a count in copies. |
| `要求` and `且` | Require a positive quantity **and** enough stock before entering the function. |
| `保证` and `结果` | Guarantee that the result plus the quantity borrowed equals the original stock. |
| `返回` and `输出` | Return a value from the function and print it at the call site. |
| `测试` and `断言` | Define a test and assert a condition. The file also tests borrowing all ten copies. |

~~~powershell
.\qimo.exe 检查 docs/借书.qm
.\qimo.exe 运行 docs/借书.qm
.\qimo.exe 测试 docs/借书.qm
.\qimo.exe 体检 docs/借书.qm
~~~

`检查` checks the source without running it. `运行` prints `7册` (seven copies). `测试` runs the test blocks. `体检` reports that the compiler can prove the guarantee on the return path. The default build still checks contracts at runtime.

### Read a diagnostic in either language

Try passing a plain integer where the function requires copies. These two checks intentionally return a nonzero status. They leave the original file intact.

~~~powershell
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath docs/借书.qm
Set-Content -Encoding UTF8 -LiteralPath "$out/wrong-unit.qm" -Value $source.Replace('3册','3')
.\qimo.exe 检查 "$out/wrong-unit.qm"
.\qimo.exe 检查 "$out/wrong-unit.qm" --en --json
.\qimo.exe 说明 E107 --en
~~~

The first check reports `「借出」 册 与 整数 不匹配` at line 10, column 4. The second returns `ok` set to `false` with code `E107`. Read `diagnostics[0].message` for English guidance and `originalMessage` for the Chinese detail. Restore the unit by passing `3册`. Omit `--en` for Chinese diagnostics. See the [English diagnostic reference](诊断.en.md).

For a runtime exercise, make a separate copy of the original and run it with `运行`. Changing `3册` to `11册` fails the requirement on line 4. Starting again from the original and changing `库存 - 借阅` to `库存 + 借阅` fails the guarantee on line 5. Both report `E301`. The source location tells you which condition failed.

## Review a policy change

The [小书房 project](../示例/小书房) (small library) has a [manifest](../示例/小书房/契墨.json) that names [主程序.qm](../示例/小书房/主程序.qm) as its entry point. `引入 “借期.qm”` imports the [loan period table](../示例/小书房/借期.qm). Read `规则` as a rule table and `当 … 则 … 因 …` as “when … return … because …”.

~~~qm
规则 借期（身份：读者，类别：书类） → 天 {
    当 任意，工具书 则 7天 因 “工具书限借一周”
    当 学生，普通书 则 30天 因 “学生借阅”
    当 教师，普通书 则 60天 因 “教学备课”
}
~~~

`任意` matches either reader. Reference books (`工具书`) have a seven-day limit. Ordinary books (`普通书`) have a 30-day limit for students (`学生`) and a 60-day limit for teachers (`教师`). The application uses `依据` to retrieve the reason from the matching row.

~~~powershell
$project = '示例/小书房'
.\qimo.exe 运行 $project
.\qimo.exe 测试 $project
.\qimo.exe 试判 $project 借期 教师 普通书
.\qimo.exe 反推 $project 借期 7天
.\qimo.exe 严守 $project "$project/借期.qmc"
~~~

The project prints `在架 7册` and `教师借普通书 60天 教学备课`. Its two tests and four reader/book combinations pass. `试判` explains one decision, including its source line. `反推` finds all inputs that yield seven days. `严守` checks the separate [expectations](../示例/小书房/借期.qmc) and requires coverage of the entire input domain.

The [old table](../示例/小书房/原案.qm) gave teachers 45 days for ordinary books. Compare it with the project, restrict the permitted change to [one case](../示例/小书房/只改教师.qmc) and identify affected [loan records](../示例/小书房/借阅.csv).

~~~powershell
.\qimo.exe 变更 "$project/原案.qm" $project 借期 `
    --明细 "$project/借阅.csv" --严约 "$project/借期.qmc" `
    --限改 "$project/只改教师.qmc" --报告 "$out/changes.html"
.\qimo.exe 构建 $project "$out/library.exe" --严查 --严约 "$project/借期.qmc"
~~~

Open `changes.html` in the output folder. Exactly one record, `J002`, changes from `45天` to `60天`. The reason stays `教学备课` (preparing lessons). The comparison runs without executing the application. The build checks both permission declarations and the external expectations before writing the executable.

## Call the table from another language

All four portable tools and the native Windows tool can generate the same standalone module. On Linux and macOS, run `./qimo 刻印 docs/借期.qm 借期 loan.wasm --严约 docs/借期.qmc` from the source tree and then `node 示例/跨语言嵌入/match.cjs loan.wasm 1 0`. Expect row 3, `60天`, with reason `教学备课`. If your build system uses pipes, `qimoc 刻印 借期 --目标 wasm < docs/借期.qm > loan.wasm` accepts a single source file. Give the output a new name and check the exit status before loading it. For the strict JSON input and multi-file format, see [the compiler interface](独立编译.md#从标准输入刻印一张表).

`刻印` compiles one decision table for use inside another process. Use the [single-file version](借期.qm) of the same rules and its [expectations](借期.qmc). Once the host has loaded a table, it can answer many queries without launching Qimo or reading the source. Only load artifacts from a trusted source. Loading a DLL executes native code inside the host.

~~~powershell
.\qimo.exe 刻印 docs/借期.qm 借期 "$out/loan.wasm" --严约 docs/借期.qmc
.\qimo.exe 刻印 docs/借期.qm 借期 "$out/loan.dll" --严约 docs/借期.qmc
~~~

For a browser, open [the sample page](https://pugyy.github.io/qimo-lang/rules/) or use `示例/跨语言嵌入/查表.html` with `qimo-rule.js` next to it. The browser evaluates the selected table locally. For a Go service on Linux, macOS or Windows, [the reusable package](../portable/rules) accepts Wasm bytes, supports concurrent calls and can check an expected digest at load time.

Choose one of the [five host examples](../示例/跨语言嵌入/README.md). Node.js runs the standalone Wasm module. Python, Go, C# and Java use the Windows x64 DLL. Python and Go need only their standard libraries. For C#, the PowerShell 7.2+ launcher (`pwsh`, Windows x64) compiles the supplied class with `Add-Type`. No separate .NET SDK or NuGet packages are needed. For Java, use JDK 22 or newer and set `GSON_JAR` to the path of a local Gson JAR. The example was tested with Gson 2.13.2.

~~~powershell
node 示例/跨语言嵌入/match.cjs "$out/loan.wasm" 1 1
python 示例/跨语言嵌入/match.py "$out/loan.dll" 1 1
go run 示例/跨语言嵌入/match_windows_amd64.go "$out/loan.dll" 1 1
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 "$out/loan.dll" 1 1
java --enable-native-access=ALL-UNNAMED --class-path $env:GSON_JAR 示例/跨语言嵌入/Match.java "$out/loan.dll" 1 1
~~~

Each example takes the reader first, then the book category. Enum values start at zero, so `1 1` means a teacher borrowing a reference book. All five examples return the same decision.

~~~json
{"row":1,"value":"7天","reason":"工具书限借一周"}
~~~

### Use enum labels in C# and PowerShell

The [PowerShell launcher](../示例/跨语言嵌入/match.ps1) accepts `-Text` to resolve labels from the DLL metadata. The first call repeats the seven-day decision. The second changes the book category to an ordinary book, giving `60天` with reason `教学备课`.

~~~powershell
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 -Text "$out/loan.dll" 教师 工具书
pwsh -NoProfile -File 示例/跨语言嵌入/match.ps1 -Text "$out/loan.dll" 教师 普通书
~~~

In a Windows x64 .NET 6+ application, include [QimoRuleTable.cs](../示例/跨语言嵌入/QimoRuleTable.cs). Open the verified DLL with `using var loan = new Qimo.RuleTable(path);` where `path` is its absolute path. Call `loan.Decide(1L, 1L)` or `loan.DecideText("教师", "工具书")` and read `Row`, `Value` and `Reason`. The wrapper generates the call signature at runtime and requires a JIT-capable host. NativeAOT is unsupported.

### Reuse a Wasm instance

Save this as `query.cjs` in the output folder and run it from the repository root. The [Node.js wrapper](../示例/跨语言嵌入/match.cjs) accepts enum labels or exact ABI integers as JavaScript `BigInt` values.

~~~js
const {readFileSync} = require('node:fs')
const {resolve} = require('node:path')
const {loadTable} = require(resolve('示例/跨语言嵌入/match.cjs'))

const loan = loadTable(readFileSync(process.argv[2]))
console.log(JSON.stringify(loan.decide('教师', '普通书')))
console.log(JSON.stringify(loan.decide(0n, 0n)))
~~~

~~~powershell
node "$out/query.cjs" "$out/loan.wasm"
~~~

The two results are `60天` for a teacher and `30天` for a student. Both are for ordinary books.

If you write your own host, use the [table ABI](独立编译.md). The `qimo_match` function takes signed 64-bit integers in declaration order and returns a 32-bit row number. Zero signals invalid input, for example `1 2` in this table. Reject it before indexing. A valid result selects `rows[row - 1]` in the UTF-8 JSON metadata. Read the `qimo` custom section in Wasm or the NUL-terminated `qimo_meta` data export in the DLL. The metadata includes `abi` (currently 1), input order, enum members, scales and each row's text value and reason. Row order can change. Store the policy version alongside the decision.

### Keep money exact

The [shipping example](../示例/精确计费.qm) uses `定点[元] 精度 2` (fixed-point yuan with two decimal places). The command-line hosts accept the scaled integer, so pass 4,998 cents as `4998`.

~~~powershell
.\qimo.exe 刻印 示例/精确计费.qm 寄费 "$out/fee.wasm"
node 示例/跨语言嵌入/match.cjs "$out/fee.wasm" 1 4998
node 示例/跨语言嵌入/match.cjs "$out/fee.wasm" 1 4999
~~~

The shipping fee falls from `4.50元` to `0.00元` at exactly `49.99元`. In the JavaScript API, pass a decimal string such as `'49.98'` or a scaled `4998n`. The wrapper rejects excess precision. Apply your business rounding policy before calling it.

## Decide what a program can access

`权限` reports capabilities reachable from the entry point and from tests separately. `权限（终端）` declares a terminal-only ceiling. `严查` requires explicit declarations where capabilities are needed. The report describes possible access. It cannot tell you which specific file a run will open.

~~~powershell
.\qimo.exe 权限 示例/小书房
.\qimo.exe 严查 示例/小书房
.\qimo.exe 权限 示例/寄单
~~~

The library needs terminal access at its entry point and no capabilities in tests. The [shipping project](../示例/寄单) also needs file access. On this Windows build, `运行` and `测试` use AppContainer by default. Use `沙箱` to supply a particular input file and request a particular output.

~~~powershell
.\qimo.exe 沙箱 示例/寄单 --带入 示例/寄单/订单.csv `
    --取回 明细.csv "$out/orders.csv" -- 订单.csv 明细.csv
Get-Content -Encoding UTF8 -LiteralPath "$out/orders.csv"
~~~

`--带入` copies the input under its original filename. `--取回` names the file to bring back and a fresh destination on the host. The two names after `--` are arguments for the program inside the sandbox. The first data row starts with `A001,5`.

The sandbox supports a limited set of capabilities, including files in its workspace, terminal I/O, databases, clocks and cryptographic services. It excludes network and desktop window access. The compiler itself reads projects and dependencies on the host. Review these inputs before using the tools.

The [loopback example](../示例/异步回声.qm) needs network access even though it stays on the same machine. The first command below stops with `E305`. Run the second only after reviewing the source and deciding to grant the program your account's access. Place `--受信` (trusted) **before** the project path.

~~~powershell
.\qimo.exe 运行 示例/异步回声.qm
.\qimo.exe 运行 --受信 示例/异步回声.qm
~~~

Launching a generated EXE directly runs it as a normal Windows process. For a Qimo executable you trust, `QIMO_ALLOW` can further restrict runtime capability categories. This setting does not provide OS isolation or restrict individual paths. Scope it to the invocation and restore the previous value.

~~~powershell
$saved = $env:QIMO_ALLOW
try {
    $env:QIMO_ALLOW = '终端'
    & "$out/library.exe"
} finally {
    $env:QIMO_ALLOW = $saved
}
~~~

## Review a local package before locking it

The [streaming ledger](../示例/管道核账) imports `@流式JSON` from the project's `包` directory. Verify the existing lock before running the tests.

~~~powershell
.\qimo.exe 核包 示例/管道核账 --json
.\qimo.exe 测试 示例/管道核账
~~~

For a small offline exercise, package the [clamping function](../扩展/取整.qm), install it into a new command-line project and inspect the installed source.

~~~powershell
.\qimo.exe 新建 "$out/ClampApp" 命令行
.\qimo.exe 制包 扩展/取整.qm 1.0.0 "$out/limit.qmp"
.\qimo.exe 装包 "$out/ClampApp" "$out/limit.qmp"
Get-Content -Encoding UTF8 -LiteralPath "$out/ClampApp/包/取整.qm"
~~~

Replace the generated starter in `ClampApp/主程序.qm` with the following three lines. The alias `界内` qualifies calls to this package.

~~~qm
引入 “@取整” 为 界内
权限（终端）
输出（界内.限额（80，1，50））
~~~

~~~powershell
.\qimo.exe 锁定 "$out/ClampApp"
.\qimo.exe 核包 "$out/ClampApp"
.\qimo.exe 运行 "$out/ClampApp"
~~~

The output is `50`. Use `qimo 列包` with the project directory to inspect installed versions and source digests. These steps also work with the portable CLI when the package source is available. `锁定` writes `契墨.lock` for the packages actually imported. `核包` checks the local dependency contents against it. Review changes before refreshing the lock. A digest match alone does not identify the publisher. See [projects and dependencies](原生与工程.md) for package indexes and reproducible installs.

## Edit and debug in VS Code

Install the [VS Code extension](../编辑器/VSCode/README.md#english). In user settings, set `qimo.executable` to the absolute path of the native `qimo.exe`. Enable `qimo.englishDiagnostics` for English guidance alongside the Chinese detail. Open the repository root as a trusted workspace after reviewing it.

The language server reads incremental edits from the editor buffer. Diagnostics, completion and navigation can reflect unsaved changes. Save files before running project checks, tests or a debug session.

1. Open [docs/借书.qm](借书.qm). Set a conditional breakpoint on line 7, `返回 库存 - 借阅`. Enter `借阅 > 0册 且 库存 >= 借阅`.
2. Press **F5** and select Qimo (`契墨`) if prompted. In Watch, evaluate `库存 - 借阅`. The result is `7册`.
3. Inspect the caller in the stack. Use **F10** to step over, **F11** to step in, **Shift+F11** to step out and **F5** to continue.

For a repeatable launch, add this entry to the `configurations` array in `.vscode/launch.json`.

~~~json
{
  "type": "qimo",
  "request": "launch",
  "name": "Borrow three copies",
  "program": "${workspaceFolder}/docs/借书.qm",
  "stopOnEntry": false,
  "test": false,
  "args": []
}
~~~

The extension starts an isolated main-thread debug session. You can update breakpoints during execution, add a hit condition such as `% 3` for every third visit and expand structured variables on demand. Watch expressions are read-only and cannot call user functions. Pause and live breakpoint changes take effect at statement boundaries, so a blocking call can delay them.

For another editor, start `qimo.exe` over standard I/O with the following argument arrays. See the [protocol notes](自主前端.md) and the [language service](../工具/服务验收.cjs) and [debug adapter](../工具/调试验收.cjs) tests.

| Protocol | Arguments | Client behavior |
|---|---|---|
| LSP | `["语言服务","--en"]` | Associate `*.qm`. Use incremental sync (kind 2), zero-based UTF-16 positions and ordered edits. On `E321`, send the full text with a higher version or reopen the file. |
| DAP | `["调试协议"]` | Launch with an absolute local `program` path. Replace breakpoints per source file. Refresh frames and variable references after each stop. |

For both protocols, count UTF-8 bytes in `Content-Length` and reserve standard output for protocol messages.
