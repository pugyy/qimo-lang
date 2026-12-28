# 用契墨重建契墨

本文对应 [V1.0.0 · build.20261228](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0%2Bbuild.20261228)。请在受信任的源码目录里操作。自举会执行刚生成的编译器。下面每个输出目录或文件都需使用新名称。

| 手里的输入 | 可做的事 |
|---|---|
| [Windows x64 完整包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Windows-x64.zip) | 直接编译应用、自举和复建离线网页。包括两份生成的运行库和 VSIX |
| [Windows x64 精简包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Standalone-Windows-x64.zip) | 使用同样的三份 EXE、示例、手册和签名包目录。自举时另取对应标签的内核源码 |
| [Git 源码](https://github.com/pugyy/qimo-lang/tree/v1.0.0%2Bbuild.20261228) | 用一个已核验的同版 `qimo.exe` 引导，或使用 Node.js 从头生成种子。仓库不跟踪 `基座.qm`、`网基.qm`、`front.wasm` 和离线 HTML |

先核对[下载摘要](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-SHA256.txt)和[构建清单](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-build.json)。清单把提交号、工具摘要和索引修订号放在一起。请从已信任的渠道取得摘要。仅比较同一下载位置的文件与摘要无法排除两者一起被替换。

## Windows 原生自举

在完整包根目录打开 PowerShell。使用同一标签的 Git 源码时，将新构建的 `qimo.exe` 或来自精简包的同版 `qimo.exe` 放在根目录。以下流程仅需契墨工具及系统组件。

~~~powershell
.\qimo.exe 版本 --json
.\qimo.exe 自检
.\qimo.exe 自举 重建 --内核 内核
.\重建\qimo.exe 自检
.\重建\qimo.exe 研习台 研习台 重建\契墨研习台.html
~~~

[自举](内核/自举.qm)复制可信源码和图标到新目录，忽略已有的两份生成运行库。它从[本机层](内核/本机)铸出运行库，用新编译器继续编译下一代，再比较编译器、开发命令、工作台与运行库。中间结果在 `重建/复核`。网页打包器读取内核、素材和根目录的 `LICENSE`，输出单文件网页。直接打开它，可以试一次「借 11 册」。

完整包可以逐个比对以下四份文件。只从 Git 和单个工具开始时，与[验证记录](docs/验证.md)比对。

~~~powershell
foreach ($名 in 'qimo.exe','qmcc.exe','契墨工作台.exe','契墨研习台.html') {
    $原 = (Get-FileHash -LiteralPath $名 -Algorithm SHA256).Hash
    $新 = (Get-FileHash -LiteralPath (Join-Path '重建' $名) -Algorithm SHA256).Hash
    if ($新 -ne $原) { throw "产物有差异 $名" }
    "一致  $名  $新"
}
~~~

## 用独立前端复核种子

本节使用 Node.js 24.14.1。在 Windows x64 上可直接从 Git 源码开始，机器上无需已有的契墨程序。

~~~powershell
node 工具/异源自举.cjs --export 异源 --report 异源.json
.\异源\qimo.exe 自检
.\异源\qimo.exe 自举 第二代 --内核 内核
node 工具/异源自举.cjs --compare 第二代 --report 复核.json
~~~

在 Linux、macOS 上可用 `node 工具/异源自举.cjs --seed-only --report seed.json` 生成三项种子摘要。此模式不会尝试运行 Windows EXE。Windows 工作流还从固定历史种子出发，核对下载包和程序摘要，生成过渡工具，再对照两条路线的字节。可复现性检查的信任根包括对应的源码、独立 JavaScript 引导器、Node.js、系统及验证环境。两条路线仍共用被编译的契墨源文件，字节相同无法证明源程序没有缺陷。

## 编译随行宿主与独立终端编译器

随行版使用 Go 1.27.5 和 Node.js 24.14.1。`go generate` 从受信的 `.qm` 源码生成嵌入式编译器。macOS ARM64 启用 `CGO_ENABLED=1` 并安装原生编译工具，其他发行目标使用 `CGO_ENABLED=0`。构建依赖及对应许可见 [portable/THIRD_PARTY.md](portable/THIRD_PARTY.md)。在 Linux 或 macOS 上执行以下命令。

~~~sh
cd portable
go mod download
go mod verify
go generate .
go vet ./...
go test -count=1 ./...
go build -mod=readonly -buildvcs=false -trimpath -o qimo .
./qimo 自检
./qimo 运行 ../docs/借书.qm
~~~

Windows 下输出使用 `qimo.exe`。各随行宿主能运行终端程序和受限文件区，权限与操作系统要求见[随行隔离](docs/随行隔离.md)。独立编译器 `qimoc` 的标准输入协议、Linux x64、Linux ARM64、macOS ARM64 和 WASI 四向重建见[独立编译](docs/独立编译.md)。

## 双语参考

命令用法和签名分别来自[命令索引](内核/命令索引.qm)、[调用说明](内核/调用说明.qm)和[标准库](内核/标准库.qm)。[英文释义](内核/英文参考.qm)在命令行、语言服务和[英文参考](docs/reference.en.md)之间共用。扩展接口从实际公开声明读取，[扩展简介](工具/英文参考/扩展.tsv)按包名与源码匹配。

在源码目录用本次重建的工具运行 `node 工具/更新参考.cjs .\qimo.exe --check`。维护者修改后可用 `--write` 更新中英两套文档，再检查实际差异。生成器会比较两种语言的词目顺序、签名、效果、命令行参数和平台差异。检查通过仍需人工核对译文是否准确。

## 验收

以下脚本在 Windows x64 完整开发包中使用 PowerShell 7.2 或更高版本。源码检出也可用 `-Tool` 指定已核实的种子。

~~~powershell
.\工具\工业验收.ps1
.\工具\工业验收.ps1 -Full
.\工具\工业验收.ps1 -Stress -RequireSameTool
~~~

- 默认检查工具版本、自检、示例、包锁、接口与行为基线。
- `-Full` 需要 Node.js 24、64 位 Python 3 和可用的 AppContainer。请让 `node` 与 `python` 都能从命令行直接调用，Python 须保留断言。会重建内核和网页、比较独立引导结果，并验证文法、权限、参考文档、编辑器、竞争检查、应用打包与目标一致性。
- `-Stress` 包含完整验收，并把增量编译用例扩大到 1,000 个模块。
- `-RequireSameTool` 对比重建的三份 EXE 与种子旁的同名程序。源码发生变化时可先检查新一代，再以新一代重跑。
- `-ExpectedSHA256` 在执行种子前核对 64 位十六进制 SHA-256。`-ExportTools` 保留本轮重建产物与 DDC 报告，供独立测试使用。

所有平台的实际工具版本、命令和依赖摘要以[工作流](.github/workflows/industrial.yml)为准。另见[生成文件](docs/自铸.md)、[显式 IR](docs/显式IR.md)、[试验结果](docs/验证.md)和[发行打包](docs/发布.md)。
