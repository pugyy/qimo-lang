# 用契墨重建契墨

**适用本次 V1.0.0 的 Windows x64 工具和源码。** 自举从一个受信的 `qimo.exe` 开始。内核、工作台和两套代码生成器都随源码提供。重建不需要 Go、.NET SDK、bflat、Python、Node、C 编译器或外部汇编器。

## 取得同一套输入

- 最简单的方式是下载[完整开发包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-Windows-x64.zip)。先核对[发布摘要](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-SHA256.txt)，再解压到新目录。
- 也可取[对应标签的源码](https://github.com/pugyy/qimo-lang/tree/v1.0.0)，把本次[精简包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-Standalone-Windows-x64.zip)中的 `qimo.exe` 放在源码根目录。GitHub 自动生成的源码压缩包不带可执行种子。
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
