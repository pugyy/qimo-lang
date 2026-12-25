# 从源码构建契墨

请先查阅[版权与许可](LICENSE)。个人可按许可进行非商业学习和验证，参与开发需事先获得书面许可。

直接体验请用 [研习台](https://pugyy.github.io/qimo-lang/#borrow) 或 [Windows 预览包](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0-preview.1)。本页适用于 Git 克隆的源码目录。

## 单独重建 qmcc.exe

有本地 Windows x64 种子时，用 PowerShell 执行 .\重建内核.ps1 新目录。只需 qmcc.exe 和内核下的契墨源码。以下工具链要求仅适用于重建完整兼容包。

## Windows x64 完整兼容包

需要 PowerShell、Go 1.25 或更高版本，以及 .NET Framework 4.x 的 64 位 C# 编译器。脚本使用 Windows 目录中的 Microsoft.NET\Framework64\v4.0.30319\csc.exe。当前测试环境为 PowerShell 7、Go 1.27.5、.NET Framework 4.8。首次构建直接使用仓库中的运行库基座，无需下载 qmcc.exe。

~~~powershell
git clone https://github.com/pugyy/qimo-lang.git
cd qimo-lang
.\从源码构建.ps1
.\qmcc.exe 试判 示例/中文规则.qm 运费 会员 50元
.\qimo.exe 测试 示例/中文规则.qm
~~~

Go 没有放在 PATH 里时，用「.\从源码构建.ps1 -GoExe D:\go\bin\go.exe」指定位置。建议在干净的克隆中执行。脚本会更新根目录下的三个工具和 compiler 中的构建产物，保留 rebuild 下的中间结果。

1. 在独立暂存目录中用 C# 生成运行器，用 Go 构建只用于启动的完整前端。此时自主编译器的嵌入位置为空。
2. 用 QVM 执行内核/编译器.qm，编译该编译器自身，生成第一个 qmcc.exe。
3. 再由 qmcc 连续编译三代。比对摘要后，将自举结果嵌入完整工具并重建。两套前端都要通过免邮规则的严格约定检查。

上面的兼容构建使用随附的 [基座.qm](内核/基座.qm) 生成种子，随后从契墨本机层源码重新生成基座。详见[运行库维护](docs/自铸.md)。

## 单独验证

~~~powershell
.\自验内核.ps1
python qa/front.py
python qa/ink.py
.\web\重建.ps1
~~~

后面三条还需要 Python 3。网页重建使用 Go 工具链的 wasm_exec.js。离线网页测试运行「node qa/web.cjs」，需要 Node.js、playwright-core 和 Microsoft Edge。完整包中的「复测.ps1」还会校验工作台、应用、预置包和运行器功能，具体环境见 [验证记录](docs/验证.md)。

## 选择后端

| 入口 | 用途 | 依赖 |
|---|---|---|
| qmcc.exe | 规则、自举、控制台、窗口、SQLite、同步 TCP | Windows x64 |
| qimo.exe 构建 | 完整语言，默认 QVM | Windows .NET Framework |
| qimo.exe 构建 --自主 | 完整前端预检，使用嵌入的 qmcc 生成 EXE | 仅支持自主子集 |
| qimo.exe 构建 --原生 | 包括 GUI 在内的原生应用 | bflat 8.0.2 与 NativeAOT，完整包随附。源码目录可把 QIMO_BFLAT 设置为 bflat.exe 绝对路径 |

[自主前端](docs/自主前端.md) · [应用开发](docs/应用开发.md) · [原生路径](docs/原生与工程.md)

## 文档中的路径

部分手册以完整离线包为工作目录。原生成品、预置的本地包索引以及第三方工具在下载包中。源码仓库保存示例和重建工具，未提交生成的 EXE、DLL 和离线安装包。
