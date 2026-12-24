<div align="center">

<img src="docs/契墨印.svg" width="68" height="68" alt="Qimo seal">

# Qimo · 契墨

**A statically typed programming language with Chinese syntax and executable contracts**

[Try Qimo](https://pugyy.github.io/qimo-lang/#borrow) · [Windows x64 preview](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0-preview.1) · [Build from source](BUILDING.md) · [中文首页](README.md)

</div>

## What the name means

**契** means an agreement. **墨** means ink. Qimo lets you put the conditions a program must satisfy next to the code that implements them. Readers can see the promise, and the program can check it.

Qimo supports command-line tools, spreadsheet processing and Windows desktop applications. Units catch mismatched quantities at compile time. Decision tables carry reasons, and an independent specification can check the behavior of rules written by a person or drafted by a model.

## Borrowing a book

~~~text
单位 册

函数 借出（库存：册，借阅：册） → 册
    要求 借阅 > 0册 且 借阅 ≤ 库存
    保证 结果 + 借阅 == 库存
{
    返回 库存 - 借阅
}

输出（借出（10册，3册））
~~~

The unit **册** counts books. The precondition **要求** limits borrowing to the available stock. The postcondition **保证** checks that the remaining and borrowed copies add up to the original stock.

[Open the example](https://pugyy.github.io/qimo-lang/#borrow). Borrow 3 of 10 copies to see **7册**. Try borrowing 11 and the precondition fails. The browser runs a limited single-file environment locally using WebAssembly.

[![Qimo browser lab showing the borrowing example](docs/借书研习台.png)](https://pugyy.github.io/qimo-lang/#borrow)

## Run locally

Download the [standalone compiler](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Standalone-Windows-x64.zip) or the [full development kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Windows-x64.zip). Verify the [checksums](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-SHA256.txt). Extract the package and run these commands from PowerShell on Windows x64.

~~~powershell
.\qmcc.exe 检查 docs/借书.qm
.\qmcc.exe docs/借书.qm borrow.exe
.\borrow.exe
~~~

The program prints **7册**. Only run trusted code. The standalone compiler has no OS sandbox.

For a second example, open the [decision table lesson](https://pugyy.github.io/qimo-lang/). Click **守约 → 模拟误改 → 对照 → 核对明细** to see which record is affected by a one-yuan change in a shipping threshold. See the [implementation](示例/中文规则.qm) and the [separate expectations](示例/免邮约定.qmc).

## Implementation status

The [standalone compiler](内核/编译器.qm) and [rule frontend](内核/规则前端.qm) are written in Qimo. They cover a console subset, produce Windows x64 executables and use a bundled C runtime. The self-test checks three successive builds for byte equality.

The full frontend uses Go, the VM and desktop editor use C#, and the broader native target relies on bflat and NativeAOT. Linux and macOS CLI builds have not been tested on those operating systems.

## Author and license

**Copyright © 2026 DXK ([pugyy](https://github.com/pugyy)). All rights reserved.** Qimo is source-available under a [custom license](LICENSE) for individual non-commercial learning, teaching, research and evaluation. Contributions, derivative works, redistribution, sales and commercial use require prior written permission. The Chinese text controls.

[Report a problem](https://github.com/pugyy/qimo-lang/issues/new/choose) · [Request permission](https://github.com/pugyy/qimo-lang/issues/new?template=permission.yml) · [Contribution process](CONTRIBUTING.md) · [Third-party notices](NOTICE.md)
