# <img src="docs/契墨印.svg" width="36" height="36" alt=""> Qimo · 契墨

**A statically typed programming language with Chinese syntax and executable contracts**

**契 means agreement.** Write down what a function requires and what it promises in return. **墨 means ink.** Put those conditions beside the function so people can read them and the program can check them.

Use Qimo to process spreadsheets, build command-line tools, or write desktop apps with a database. You can also work backwards from a result to find every input that produces it, or compare two rules to see who a change affects.

**[Try Qimo ↗](https://pugyy.github.io/qimo-lang/#borrow)** · [Download V1.0.0 preview](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0-preview.1) · [Language manual](docs/语言手册.md) · [Examples](示例) · [中文](README.md)

**On main** · Qimo can rebuild its runtime and compiler from Qimo source and compile the SQLite lending app as a Windows desktop executable. [Build and verify it](#how-qimo-compiles-itself).

## How many books are left?

A library lends out three of its ten copies. The return statement says how to compute the answer. The guarantee says what makes the answer correct.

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

This prints `7册`. The unit `册` counts copies and is a distinct type. Passing `3元` (three yuan) in place of `3册` is a compile-time error.

**[Open the example](https://pugyy.github.io/qimo-lang/#borrow)** and try two different mistakes.

- Click **借 11 册**. The precondition (`要求`) on line 4 rejects the request before the subtraction runs.
- Click **借 3 册**, change the minus sign in `返回` to a plus, and press Ctrl + Enter. The shelves now have 13 copies. The postcondition (`保证`) on line 5 catches the mistake.

~~~text
当前.qm:5:16  借出 未满足保证，结果 13册  [E301]
~~~

<details>
<summary>See the example in the browser lab</summary>

[![The browser lab shows the source on the left and seven remaining copies on the right.](docs/借书研习台.png)](https://pugyy.github.io/qimo-lang/#borrow)

</details>

## Run Qimo

The [browser lab](https://pugyy.github.io/qimo-lang/#borrow) and [offline HTML file](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Lab-Offline.html) run a subset of single-file programs locally.

On Windows x64, the [standalone compiler](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Standalone-Windows-x64.zip) is enough for both examples below. Choose the [full development kit](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Windows-x64.zip) for desktop apps, the editor and the debugger.

[Check the download](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-SHA256.txt), extract it and open PowerShell in the extracted directory. Both packages contain [the lending example and its test](docs/借书.qm).

~~~powershell
.\qmcc.exe 检查 docs/借书.qm
.\qmcc.exe docs/借书.qm 借书.exe
.\借书.exe
~~~

The program prints `7册`. Only run trusted code.

## How long can I keep a book?

Loan periods depend on the reader and the kind of book. Qimo checks the table for missing and overlapping cases.

~~~text
单位 天
枚举 读者 { 学生，教师 }
枚举 书类 { 普通书，工具书 }

规则 借期（身份：读者，类别：书类） → 天 {
    当 任意，工具书 则 7天 因 “工具书限借一周”
    当 学生，普通书 则 30天 因 “学生借阅”
    当 教师，普通书 则 60天 因 “教学备课”
}

输出（借期（读者.教师，书类.工具书））
~~~

**Forward.** A teacher borrows a reference book. The program prints `7天` (seven days).

**In reverse.** Which loans last seven days? Save [借期.qm](docs/借期.qm) and [借期.qmc](docs/借期.qmc) in the extracted `docs` folder. These new files are in the repository and have yet to ship in the preview archives. Run the reverse query (`反推`).

~~~powershell
.\qmcc.exe 反推 docs/借期.qm 借期 7天
~~~

~~~text
借期（任意，书类.工具书） 工具书限借一周 docs/借期.qm:6
匹配区域 1
~~~

The first field, `任意`, matches any reader. Students and teachers both get a week for reference books.

<details>
<summary>What if someone changes seven days to fourteen?</summary>

Keep the [loan policy](docs/借期.qmc) separate from the implementation.

~~~text
约定 借期（任意，工具书） == 7天
约定 借期（学生，普通书） == 30天
约定 借期（教师，普通书） == 60天
~~~

Change only `7天` on line 6 of `借期.qm` to `14天`. Check the implementation against the policy.

~~~powershell
.\qmcc.exe 严守 docs/借期.qm docs/借期.qmc
~~~

Every combination still matches exactly one row. But Qimo finds a counterexample. A student borrowing a reference book gets fourteen days despite the seven-day limit. The diagnostic points to the relevant line in each file.

</details>

## From a function to a desktop app

[借墨](示例/借墨) is a library app written in Qimo. You select a book in a window, SQLite stores the record, and this [state machine](示例/借墨/借阅.qm) decides which actions are allowed.

~~~text
流程 馆藏 {
    起点 在架
    在架 经 借出 → 在借
    在借 经 归还 → 在架
    在架 经 注销 → 注销中
    终点 注销中
}
~~~

Once a book is on loan, the only valid next action is to return it. The included test registers a copy of *The Classic of Mountains and Seas*, lends it out, checks that a second loan fails, and returns it.

More examples include [word counts](示例/词频.qm), [dates and money](示例/日常数量.qm), [Excel reports](示例/销售汇总.qm) and [comparing rule changes](docs/中文开发.md). Call Qimo rules from [Python](互通/qimo.py), [Node.js](互通/qimo.cjs) or [C](互通/demo.c).

## How Qimo compiles itself

The [compiler](内核/编译器.qm) checks Qimo source and writes Windows x64 machine code directly. The [native emitter](内核/铸基.qm) builds the [runtime](内核/本机/运行库.qm) from Qimo source. With a current qmcc.exe seed, you can rebuild both using only Qimo and Windows.

These commands target **main**. Follow the [build guide](BUILDING.md) to create your first seed. The preview downloads above predate this update.

~~~powershell
.\自验内核.ps1
.\qmcc.exe 窗口 示例/借墨/主程序.qm Library.exe
.\Library.exe trial.db
~~~

The check skips the bundled runtime snapshot, rebuilds it from source, compiles three generations of the compiler and regenerates the runtime with the third. All three compiler hashes matched. Median self-compilation time fell from 741 to 540 ms. Two small projects took about 1.5 ms longer each. [Method](docs/自铸.md) · [Raw timings](bench/铸基实测.json)

The standalone compiler supports console programs, single-window apps, SQLite and synchronous TCP. It checked and built 20 of 29 example entry points. Async tasks and workbooks require the full kit, which uses Go for the full frontend, C# for QVM and the editor, and bflat and NativeAOT for the full native target. [Example results](bench/自主示例.json)

[Build from source](BUILDING.md) · [Language specification](docs/规范.md) · [Standalone frontend](docs/自主前端.md) · [Application guide](docs/应用开发.md) · [Verification](docs/验证.md)

## Author and license

**Copyright © 2026 DXK ([pugyy](https://github.com/pugyy)). All rights reserved.**

Qimo is source-available under a [custom license](LICENSE) for individual non-commercial learning, teaching, research and evaluation. Contributions, derivative works, redistribution, sales and commercial use require prior written permission. Third-party materials retain their own licenses. The Chinese license text controls.

[Report a problem](https://github.com/pugyy/qimo-lang/issues/new/choose) · [Request permission](https://github.com/pugyy/qimo-lang/issues/new?template=permission.yml) · [Contribution process](CONTRIBUTING.md) · [Third-party notices](NOTICE.md)
