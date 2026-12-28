# <img src="docs/契墨印.svg" width="36" height="36" alt=""> Qimo · 契墨

**A statically typed programming language with Chinese syntax, units of measure and executable contracts.**

契 means an agreement. 墨 means ink. In Qimo, you can write the agreement next to the implementation. A failed requirement points to the input the function could not accept. A failed guarantee points to the promise the result broke.

**[Try Qimo in your browser](https://pugyy.github.io/qimo-lang/#borrow)** · [Get V1.0.0](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0%2Bbuild.20261228) · [Hands-on guide](docs/guide.en.md) · [Language specification](docs/spec.en.md) · [简体中文](README.md)

[Standard library and syntax](docs/reference.en.md) · [Command reference](docs/commands.en.md) · [Extension packages](docs/extensions.en.md) · [Diagnostics](docs/诊断.en.md)

For offline help, try `qimo 说明 保证 --en` for the guarantee clause or `qimo 帮助 变更 --en` for the change report command.

## Video tutorials

| Episode | English · YouTube | 中文 · Bilibili | Follow along |
|---|---|---|---|
| 01　Why I built a programming language in Chinese in the age of AI | [Watch 01](https://youtu.be/ZnYSZ-rlzIw) | [看第一期](https://www.bilibili.com/video/BV1K92GzmEp2/) | [Trace a loan policy change](示例/小书房) |
| 02　Write your first program in Chinese | [Watch 02](https://youtu.be/HF-Ae4Egnog) | [看第二期](https://www.bilibili.com/video/BV1BF1ZztEfW/) | [Open the lab](https://pugyy.github.io/qimo-lang/#borrow) · [Code and test](docs/借书.qm) |
| 03　Build a desktop library app with Qimo and SQLite | [Watch 03](https://youtu.be/S1RuSlLLiH0) | [看第三期](https://www.bilibili.com/video/BV1Ff1ozFEGA/) | [JieMo source](示例/借墨) · [Build commands](docs/应用开发.md#窗口与持久化) |

Start with episode 2 to code in your browser. In the Chinese interface, click `运行` to run or `测试` to test. Episode 3 uses the Windows x64 kit. The [sample app](示例/借墨/使用说明.txt) uses a Chinese interface and saves its database in a different folder than the version shown in the video.

## What Qimo checks

A shelf holds ten books. Trying to borrow eleven violates a precondition. Borrowing three and ending up with thirteen on the shelf violates a postcondition. Qimo points to the condition that failed.

| Feature | Project behavior |
|---|---|
| Executable contracts | `要求`, `保证`, `失败时` and `原值` have a specified evaluation order and numbered diagnostics. |
| Domain units | Units such as `册`, `元` and `天` are part of static types, while money uses exact fixed-point values. |
| Explainable rules | `试判`, `反推` and `变更` report evidence, source locations and affected regions. `--限改` restricts the permitted input regions and new results. |
| One source, several targets | The same source is checked across Windows native, Linux x64, Linux ARM64, macOS ARM64 and WASI terminal targets. |
| Capabilities | Inspect main and test permissions separately. Native Windows runs and tests use AppContainer by default. Use [`沙箱`](docs/隔离文件.md) for explicit file exchange. Reserve `--受信` for trusted code. |

These choices target inventory, billing, lending, approval and data-cleaning systems where rules matter as much as control flow. Lists, maps, generics, tasks, SQLite, HTTP, compression, encryption, LSP and DAP are included for complete projects.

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

This prints `7册`. Run `.\qimo.exe 体检 docs/借书.qm` to see a static proof of the guarantee under its precondition. Runtime checks remain enabled by default. The [shelf capacity example](docs/静态证明.md) shows how signed bounds and short-circuit evaluation affect the result. Select `查看证明` in the lab to inspect the proof, jump to the clause or download its JSON report. Try borrowing eleven. Then change the minus sign to a plus and borrow three again. The two mistakes fail on different lines.

[![Qimo's interactive editor showing seven books left on a shelf.](docs/借书研习台.png)](https://pugyy.github.io/qimo-lang/#borrow)

## Ask what a change would affect

The [sample project](示例/小书房) changes the loan period for teachers borrowing ordinary books from 45 to 60 days. The compiler can find every input region that changes, tell a changed result from a changed explanation, and match the regions against a CSV file. Just one loan in the sample changes, `J002`. You can also keep an [independent set of expectations](示例/小书房/借期.qmc) to check edits by a person or a model.

[Try a second example in the browser](https://pugyy.github.io/qimo-lang/#freight). Raise the shipping threshold by one yuan and generate a report under `对照`. The HTML includes before-and-after values, source locations, affected record IDs and test cases.

### Reuse the approved table

The same rules can power an existing application. Linux, macOS and Windows tools can generate identical table bytes. Compile the loan policy into a Wasm module for Node.js or a Windows x64 DLL for C#, Python, Go or Java. A query returns the matching row, exact result and reason. The caller can reuse the table without launching the compiler. The [English walkthrough](docs/guide.en.md) covers policy review, embedding, failure handling and debugging. Check [the license](LICENSE) before redistribution or commercial use.

[Try the table](https://pugyy.github.io/qimo-lang/rules/) with the sample loan rules. Switch from 普通书 (ordinary book) to 工具书 (reference book) to see the outcome and reason change together. The [Go package](portable/rules) can reuse the same Wasm bytes on all four supported systems.

Before switching over, [compare the table with decisions from an existing system](docs/试点核对.md) offline. The report separates changed outcomes, changed reasons, missing reasons and invalid rows. It records daily counts and version digests without saving the input rows.

[Performance measurements](docs/同轮性能.md) include 16 Windows x64 workloads. The report compares current and historical native Qimo, the older QVM and a Go reference implementation on the same machine.

## Run it locally

The [release page](https://github.com/pugyy/qimo-lang/releases/latest) includes portable tools for Windows x64, Linux x64, Linux ARM64 and macOS ARM64, a WASI compiler and a [VS Code extension](编辑器/VSCode). See [platform restrictions](docs/验证.md#已知边界) for details.

### Start on Linux or macOS

Choose the portable tool for [Linux x64](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Linux-x64), [Linux ARM64](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Linux-arm64) or [macOS ARM64](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-macOS-arm64). Check its digest against [Qimo-SHA256.txt](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-SHA256.txt), save it as `qimo` in a new directory and open a terminal there. The templates are built in.

~~~sh
chmod u+x ./qimo
./qimo 自检
./qimo 新建 Library 规则
./qimo 测试 Library
./qimo 运行 Library
./qimo 变更 Library/原案.qm Library 借期 --明细 Library/借阅.csv --严约 Library/借期.qmc --限改 Library/只改教师.qmc --报告 changes.html
./qimo 构建 Library ./library-cli
./library-cli
~~~

The last two commands build and run a standalone terminal program for the current platform. The output should show seven books left and a 60-day loan. Open `changes.html` to confirm that the new policy affects only record J002.

### Start on Windows

Download the [full Windows x64 kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Windows-x64.zip) or the [compact kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Standalone-Windows-x64.zip). Verify the [checksums](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-SHA256.txt) and extract into a fresh directory. Both kits include the same native compiler, development CLI and desktop editor. Run these commands in PowerShell from the directory containing `qimo.exe`.

~~~powershell
.\qimo.exe 自检
.\qimo.exe 新建 Library 规则
.\qimo.exe 测试 Library
.\qimo.exe 运行 Library
.\qimo.exe 变更 Library/原案.qm Library 借期 --明细 Library/借阅.csv --严约 Library/借期.qmc --限改 Library/只改教师.qmc --报告 changes.html
.\qimo.exe 构建 Library Library.exe
.\Library.exe
~~~

Open `changes.html` locally. The report compares the two rule definitions without running the application. Only execute trusted programs and tests.

The [offline lab](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0%2Bbuild.20261228/Qimo-Lab-Offline.html) includes 16 exercises and a scratch editor. It compiles single-file programs locally to WebAssembly. Native windows, SQLite, host files and networking require the desktop target.

## How the tools are built

The compiler, development CLI, desktop editor and runtime sources are written in Qimo. The Windows backend emits x64 PE files directly and uses Windows system components. The browser UI and host bindings use JavaScript. With the Windows kit, you can build applications and bootstrap the compiler without installing Go, .NET, Python or a C toolchain. The portable command-line tools include a Go host. The native terminal backends emit ELF for Linux x64 and ARM64 or Mach-O for macOS ARM64. Inspect [the compiler’s block and SSA report](docs/显式IR.md) with `.\qimo.exe 中间码 docs/借书.qm --json`.

From a full kit, run `.\qimo.exe 自举 rebuild` to regenerate both runtimes and compare consecutive generations of the compiler and tools. A separate JavaScript bootstrap checks the runtime and compiler bytes directly from source. See the [build instructions](BUILDING.md) and [verification notes](docs/验证.md) in Chinese.

**Already have V1.0.0?** This build uses the unique tag `v1.0.0+build.20261228` and leaves the historical `v1.0.0` tag unchanged. Extract it into a new directory and compare `.\qimo.exe 版本 --json` with the [verification record](docs/验证.md). The [earlier source](https://github.com/pugyy/qimo-lang/tree/2da9d855dabac964d0d3b0fde46d4a8ce8937898) remains available in Git history.

## Working on a project

Try the [algorithm examples](示例/算法), the [binary search library](扩展/有序查找.qm) or the [delivery planner](示例/配送选路). The planner uses a priority queue to find the cheapest routes and preserves order for deliveries with equal costs. The language server supports incremental updates, workspace symbols, references and rename. The Windows debug adapter supports conditional breakpoints, expandable values and read-only expressions. For a reproducible build, run `qimo 核包 project --json` to compare imported packages with the project lock. Missing or obsolete entries fail verification.

The [validation record](docs/验证.md) separates this build from earlier releases using the same version number. The [audit review](docs/审计复核.md) records fixed findings and remaining boundaries. Security reports belong in [SECURITY.md](SECURITY.md), and the release gates are documented in [docs/发布.md](docs/发布.md). The [build guide](BUILDING.md) covers native bootstrap, Windows and WASI output comparisons, and the 1,000-module incremental build check.

## License

© 2026 DXK ([pugyy](https://github.com/pugyy)). All rights reserved. Qimo is source-available under a [custom license](LICENSE). Personal non-commercial learning, teaching, research and evaluation are permitted under its terms. Read the [participation guidelines](CONTRIBUTING.md) and [third-party notices](NOTICE.md) before contributing or redistributing any material.
