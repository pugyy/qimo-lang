# 用契墨重建契墨

**适用本次 V1.0.0 的 Windows x64 工具和源码。** 自举从一个受信的 `qimo.exe` 开始。内核、工作台和两套代码生成器都随源码提供。重建不需要 Go、.NET SDK、bflat、Python、Node、C 编译器或外部汇编器。

## 取得同一套输入

- 最简单的方式是下载[完整开发包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261227/Qimo-Windows-x64.zip)。先核对[发布摘要](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261227/Qimo-SHA256.txt)，再解压到新目录。
- 也可取[对应标签的源码](https://github.com/pugyy/qimo-lang/tree/v1.0.0%2Bbuild.20261227)，把本次[精简包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261227/Qimo-Standalone-Windows-x64.zip)中的 `qimo.exe` 放在源码根目录。GitHub 自动生成的源码压缩包不带可执行种子。
- 早先使用相同版本名的工具与本次不同。请将 `.\qimo.exe 版本 --json` 的 `toolSHA256` 与[验证记录](docs/验证.md)对照。不要把不同版的内核、网页素材和种子混放。

## 从三行命令开始

在根目录打开 PowerShell。每次选择尚不存在的新目录。路径里有空格时请加引号。

~~~powershell
.\qimo.exe 自检
.\qimo.exe 自举 重建
.\重建\qimo.exe 自检
~~~

自举复制受信的 `.qm` 源码和图标到新目录，忽略现成的 `基座.qm` 与 `网基.qm`。它从[本机层](内核/本机)重建两套运行库，以新编译器继续编译下一代，并比较两代的编译器、运行库、开发命令、网页运行库和工作台。中间文件保存在 `重建/复核`。输入目录里的工具保持原样。

`自举通过` 表示两代产物稳定。要复现这次分发的字节，还需检查是否显示「重建的开发命令与当前工具逐字节一致」。如果源码已变，即使只改注释，嵌入程序的源码摘要也可能不同。

## 复核三个程序和离线网页

以下从完整包根目录继续。只从 Git 源码和一个种子开始时，请将各文件摘要与[记录](docs/验证.md)对照。

~~~powershell
.\重建\qimo.exe 研习台 研习台 重建\契墨研习台.html
foreach ($名 in 'qimo.exe','qmcc.exe','契墨工作台.exe','契墨研习台.html') {
    $原 = (Get-FileHash -LiteralPath $名 -Algorithm SHA256).Hash
    $新 = (Get-FileHash -LiteralPath (Join-Path '重建' $名) -Algorithm SHA256).Hash
    if ($新 -ne $原) { throw "产物有差异 $名" }
    "一致  $名  $新"
}
~~~

`研习台` 的输入还包括素材目录上层的 `LICENSE`。HTML 打包器会把网页编译器、练习、界面、运行脚本和许可文本放入同一文件。用浏览器直接打开并试一次「借 11 册」。只需要网页编译器时，用 `.\重建\qimo.exe 研习台 研习台 重建\编译器.wasm`。

## 使用另一份受信的源码

`自举` 默认从执行文件旁边找 `内核`，也能显式指定。开发命令本身已包含编译能力，普通用户只编译应用时不需要内核目录。

~~~powershell
.\qimo.exe 自举 从源码复建 --内核 .\内核
.\从源码复建\qmcc.exe docs/借书.qm 复建借书.exe
.\复建借书.exe
~~~

单独复建图标、字表或运行库时参阅[自铸与生成文件](docs/自铸.md)。只对可信的编译器源码和素材执行这些命令。自举会运行新生成的编译器。两代字节相等可以检查复现性，不能单独证明初始种子安全或程序行为正确。

[前端](docs/自主前端.md) · [原生内核](docs/自主内核.md) · [WebAssembly 与刻印](docs/独立编译.md) · [参与和授权](CONTRIBUTING.md)

## 复测与发布验收

在 Windows x64、PowerShell 7.2 或更新版本中进入解压目录。默认检查可在两种开发包中执行。完整检查需要完整包，或源码检出加 `-Tool` 指向受信的种子。测试辅助程序使用 Node.js 内置模块运行 WASI 和协议客户端，本机验证采用 Node.js 24。契墨编译应用和自举均不需要 Node.js。

~~~powershell
.\工具\工业验收.ps1
.\工具\工业验收.ps1 -Full
.\工具\工业验收.ps1 -Stress -RequireSameTool
~~~

- 默认检查工具报告、七项自检、依赖摘要、算法与应用测试，以及寄单的接口兼容性。
- `-Full` 重建当前目录的内核，用生成的工具复建网页、验证示例、调试器、包复装、语言服务、沙箱与交付流程，实际运行原生和 WASI 程序，比较增量和独立构建。需要系统允许创建 AppContainer。
- `-Stress` 包含完整检查，并将普通函数的增量用例由 20 个模块扩大到 1,000 个。临时项目和生成物在退出时删除。
- `-RequireSameTool` 还要求新生成的三个 EXE 分别与种子目录中的同名程序一致。编译器源码改动后首次重建时，可以先省略该项，审阅差异后再以新工具复测。
- `-ExpectedSHA256` 在运行种子前核对指定的 64 位十六进制摘要。手动触发的仓库工作流先检查精简包和种子摘要，再用当前检出的内核执行压力检查。替换下载包时同步更新工作流中固定的摘要。

查看[集成用例](工具/集成回归.cjs)和[当前结果](docs/验证.md)。
