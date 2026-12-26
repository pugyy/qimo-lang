# <img src="docs/契墨印.svg" width="36" height="36" alt=""> Qimo · 契墨

**A statically typed programming language with Chinese syntax, units of measure and executable contracts.**

契 means an agreement. 墨 means ink. In Qimo, you can write the agreement next to the implementation. A failed requirement points to the input the function could not accept. A failed guarantee points to the promise the result broke.

**[Try Qimo in your browser](https://pugyy.github.io/qimo-lang/#borrow)** · [Get V1.0.0](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0) · [简体中文](README.md)

## A small library

The shelf starts with ten books. Borrow three. The implementation subtracts. The guarantee independently checks that the remaining count plus the borrowed count equals the original stock.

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

This prints `7册`. Try borrowing eleven. Then change the minus sign to a plus and borrow three again. The two mistakes fail on different lines.

[![Qimo's interactive editor showing seven books left on a shelf.](docs/借书研习台.png)](https://pugyy.github.io/qimo-lang/#borrow)

## Ask what a change would affect

The [sample project](示例/小书房) changes the loan period for teachers borrowing ordinary books from 45 to 60 days. The compiler can find every input region that changes, tell a changed result from a changed explanation, and match the regions against a CSV file. Just one loan in the sample changes, `J002`. You can also keep an [independent set of expectations](示例/小书房/借期.qmc) to check edits by a person or a model.

[Try a second example in the browser](https://pugyy.github.io/qimo-lang/#freight). Raise the shipping threshold by one yuan and generate a report under `对照`. The HTML includes before-and-after values, source locations, affected record IDs and test cases.

## Run it locally

Download the [full Windows x64 kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-Windows-x64.zip) or the [compact kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-Standalone-Windows-x64.zip). Verify the [checksums](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-SHA256.txt) and extract into a fresh directory. Both kits include the same native compiler, development CLI and desktop editor. Run these commands in PowerShell from the directory containing `qimo.exe`.

~~~powershell
.\qimo.exe 自检
.\qimo.exe 新建 Library 规则
.\qimo.exe 测试 Library
.\qimo.exe 运行 Library
.\qimo.exe 变更 Library/原案.qm Library 借期 --明细 Library/借阅.csv --严约 Library/借期.qmc --报告 changes.html
.\qimo.exe 构建 Library Library.exe
.\Library.exe
~~~

Open `changes.html` locally. The report compares the two rule definitions without running the application. Only execute trusted programs and tests.

The [offline lab](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0/Qimo-Lab-Offline.html) includes 14 exercises and a scratch editor. It compiles single-file programs locally to WebAssembly. Native windows, SQLite, host files and networking require the desktop target.

## How the tools are built

The compiler, development CLI, desktop editor and runtime sources are written in Qimo. The Windows backend emits x64 PE files directly and uses Windows system components. The browser UI and host bindings use JavaScript. Application builds and bootstrapping do not require Go, .NET, Python or a C toolchain.

From a full kit, run `.\qimo.exe 自举 rebuild` to regenerate both runtimes and compare consecutive generations of the compiler and tools. Rebuilding from a source archive starts with a trusted `qimo.exe` seed. See the [build instructions](BUILDING.md) and [verification notes](docs/验证.md) in Chinese.

**Already have V1.0.0?** This release reuses the original tag and asset names. Check `.\qimo.exe 版本 --json` against the [published tool digest](docs/验证.md). The [earlier source](https://github.com/pugyy/qimo-lang/tree/2da9d855dabac964d0d3b0fde46d4a8ce8937898) remains available in the Git history.

## License

© 2026 DXK ([pugyy](https://github.com/pugyy)). All rights reserved. Qimo is source-available under a [custom license](LICENSE). Personal non-commercial learning, teaching, research and evaluation are permitted under its terms. Read the [participation guidelines](CONTRIBUTING.md) and [third-party notices](NOTICE.md) before contributing or redistributing any material.


## Working on a project

Try the [algorithm examples](示例/算法) or the [binary search library](扩展/有序查找.qm). The editor service searches symbols across open documents and supports code folding. For a reproducible build, run `qimo 核包 project --json` to compare imported packages with the project lock. Missing or obsolete entries fail verification.

The [validation record](docs/验证.md) separates this build from earlier releases using the same version number. The [build guide](BUILDING.md) covers native bootstrap, Windows and WASI output comparisons, and the 1,000-module incremental build check.
