# Qimo · 契墨

**What happens to a 50-yuan order when a free-shipping threshold moves by one yuan?** Qimo is a programming language with Chinese syntax for writing rules, checking independent expectations, and tracing changes to affected records.

[Try the browser lab](https://pugyy.github.io/qimo-lang/) · [Windows x64 preview](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0-preview.1) · [中文首页](README.md)

~~~text
单位 元
规则 运费（金额：元） → 元 {
    当 未满 50元 则 5元 因 “基础运费”
    当 满 50元 则 0元 因 “满 50 元免邮”
}
输出（运费（50元））
~~~

The two rows charge 5 yuan below 50 and zero from 50 onward. Qimo checks that each input matches exactly one row. A separate expectation file can specify the result over a whole region. Strict mode also finds inputs with no expectation. The compiler can give you a concrete counterexample in each case.

In the first browser lesson, select **守约 → 模拟误改** to introduce a boundary mistake. Then select **对照 → 核对明细** to find the affected order, A002. The browser runs the checker locally via WebAssembly.

## Run locally

Extract either Windows package, open PowerShell in the extracted directory and run the following commands.

~~~powershell
.\qmcc.exe 严守 示例/中文规则.qm 示例/免邮约定.qmc
.\qmcc.exe 示例/中文规则.qm shipping.exe --严约 示例/免邮约定.qmc
.\shipping.exe
~~~

The program prints **0元**. Use trusted inputs only. The standalone compiler has no OS sandbox.

## Implementation status

The [standalone compiler](内核/编译器.qm) and [rule frontend](内核/规则前端.qm) are written in Qimo. They cover a console subset, emit Windows x64 executables and use a bundled C runtime. Three successive self-builds are checked for byte equality. The full frontend is written in Go, the VM and desktop editor in C#, and the broader native target relies on bflat and NativeAOT. Linux and macOS CLI builds have not been tested on those platforms.

For a clean source build on Windows x64, use PowerShell, Go 1.25+ and the .NET Framework C# compiler. Run **.\从源码构建.ps1** from the repository root. See [build instructions](BUILDING.md), [contributing](CONTRIBUTING.md) and [third-party notices](NOTICE.md).

## Copyright and license

Copyright © 2026 DXK (GitHub: pugyy). All rights reserved. Qimo is not open source: modification, derivative works, redistribution, sale or any commercial use require the author's written permission; contributions require prior permission and attribution. See [LICENSE](LICENSE) for the full terms. The Chinese version of the license prevails.
