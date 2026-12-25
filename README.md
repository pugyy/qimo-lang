# <img src="docs/契墨印.svg" width="36" height="36" alt=""> 契墨 · Qimo

**一门用中文表达程序逻辑、把约定写进代码的静态类型编程语言**

**契，是约定。** 写下函数对输入的要求和对结果的保证。**墨，是落笔。** 把约定写在函数旁，读代码的人看得懂，程序运行时也会逐条核对。哪条没满足，契墨就指出那一行。

你可以用契墨处理表格、编写命令行工具，也可以做带窗口和数据库的桌面应用。遇到复杂的规则，还能反过来问「哪些条件会得到这个结果？」或「改动会影响谁？」

**[在线试写 ↗](https://pugyy.github.io/qimo-lang/#borrow)**　·　[下载 V1.0.0 预览版](https://github.com/pugyy/qimo-lang/releases/tag/v1.0.0-preview.1)　·　[语言手册](docs/语言手册.md)　·　[示例](示例)　·　[English](README.en.md)

## 书架上还剩几册？

书架上有 10 册书，借出 3 册。`返回` 写的是怎么算，`保证` 写的是怎样才算对。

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

输出 `7册`。这里的 `册` 是一种类型。即使数量相同，也不能把 `3元` 当成 `3册` 传给函数。

**[打开这段程序](https://pugyy.github.io/qimo-lang/#borrow)**，试着犯两个不同的错。

- 点「借 11 册」。书不够，契墨在第 4 行指出 `借出 未满足要求`，函数还没开始做减法。
- 点回「借 3 册」，把 `返回` 里的减号改成加号，按 Ctrl + Enter。借完反倒多了 3 册，这次触发了第 5 行的 `保证`。

~~~text
当前.qm:5:16  借出 未满足保证，结果 13册  [E301]
~~~

<details>
<summary>看看这段程序在研习台里运行的样子</summary>

[![契墨研习台的借书练习，左边是源码和测试，右边显示剩余 7 册。](docs/借书研习台.png)](https://pugyy.github.io/qimo-lang/#borrow)

</details>

## 运行契墨

[在线研习台](https://pugyy.github.io/qimo-lang/#borrow)和[离线单文件](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Lab-Offline.html)都在浏览器本地运行，支持部分单文件程序。

在 Windows x64 上，下载[独立编译器](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Standalone-Windows-x64.zip)就能编译借书示例。要运行「借墨」、使用工作台和调试器，请下载[完整开发包](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-Windows-x64.zip)。

[核对校验值](https://github.com/pugyy/qimo-lang/releases/download/v1.0.0-preview.1/Qimo-SHA256.txt)后解压，在解压目录打开 PowerShell。两个包都带有[借书程序和测试](docs/借书.qm)。

~~~powershell
.\qmcc.exe 检查 docs/借书.qm
.\qmcc.exe docs/借书.qm 借书.exe
.\借书.exe
~~~

运行后会看到 `7册`。请只运行可信代码。

## 能借多久？

借期取决于读者和书的种类。把每种情况写成一行，契墨会检查有没有漏掉的组合，或是两行同时命中。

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

**正着问**，老师借工具书，能借多久？运行这段代码，得到 `7天`。

**反过来问**，哪些情况只能借 7 天？把 [借期.qm](docs/借期.qm) 和 [借期.qmc](docs/借期.qmc) 保存到解压目录的 `docs` 下，执行 `反推`。这两个文件随仓库提供，预览版压缩包里还没有。

~~~powershell
.\qmcc.exe 反推 docs/借期.qm 借期 7天
~~~

~~~text
借期（任意，书类.工具书） 工具书限借一周 docs/借期.qm:6
匹配区域 1
~~~

这里的 `任意` 包括学生和教师。只要借的是工具书，借期都是一周。

<details>
<summary>如果有人误把 7 天改成了 14 天呢？</summary>

把借阅规定另存为[独立约定](docs/借期.qmc)，改程序时保留这份原件。

~~~text
约定 借期（任意，工具书） == 7天
约定 借期（学生，普通书） == 30天
约定 借期（教师，普通书） == 60天
~~~

只把 `借期.qm` 第 6 行的 `7天` 改成 `14天`，再核对全部组合。

~~~powershell
.\qmcc.exe 严守 docs/借期.qm docs/借期.qmc
~~~

规则依然覆盖所有读者和书类，但已经违反了借阅规定。契墨会给出「学生借工具书，约定 7 天，实际 14 天」这个反例，并指出两份文件中对应的行。

</details>

## 从函数到应用

[借墨](示例/借墨)是一个用契墨写的图书借阅程序。窗口负责选书，SQLite 保存记录，能不能再借一次，由这段[馆藏流程](示例/借墨/借阅.qm)决定。

~~~text
流程 馆藏 {
    起点 在架
    在架 经 借出 → 在借
    在借 经 归还 → 在架
    在架 经 注销 → 注销中
    终点 注销中
}
~~~

一本书进入「在借」状态后，唯一允许的动作是「归还」。示例中的测试把《山海经》登记入库，连续借两次，确认第二次被拒绝后再归还。

还可以从这些[示例](示例)入手。

- **处理数据**　[统计词频](示例/词频.qm) · [计算日期与金额](示例/日常数量.qm) · [合并 Excel 工作簿并按城市汇总](示例/销售汇总.qm)
- **核对规则**　[比较改动前后的运费](https://pugyy.github.io/qimo-lang/) · [找出受影响的记录](docs/中文开发.md) · [用独立约定验收 AI 起草的代码](示例/免邮约定.qmc)
- **接入现有项目**　[Python](互通/qimo.py) · [Node.js](互通/qimo.cjs) · [C](互通/demo.c)

## 契墨是怎样编译的？

[独立编译器](内核/编译器.qm)和[规则前端](内核/规则前端.qm)用契墨编写，配合 [C 运行库](内核/runtime.c)生成 Windows x64 程序。运行 `.\自验内核.ps1` 可以让编译器连续编译自己，再比较三代产物的 SHA-256。

目前自举覆盖控制台子集。完整前端使用 Go，QVM 运行器和工作台使用 C#，完整应用的原生编译使用 bflat 和 NativeAOT。Linux 和 macOS 命令行前端尚未实机验证。

[从源码构建](BUILDING.md) · [语言规范](docs/规范.md) · [自主前端](docs/自主前端.md) · [应用开发](docs/应用开发.md) · [验证记录](docs/验证.md)

## 作者与许可

**© 2026 DXK（[pugyy](https://github.com/pugyy)）。保留所有权利。**

契墨源码公开，采用[自定义许可协议](LICENSE)。个人可按协议进行非商业学习、教学、研究和评估。参与开发、二次创作及再分发须事先取得书面许可。未经书面许可，严禁买卖、付费分发和其他商业使用。第三方材料遵循各自许可。

[反馈问题](https://github.com/pugyy/qimo-lang/issues/new/choose) · [申请授权](https://github.com/pugyy/qimo-lang/issues/new?template=permission.yml) · [参与指南](CONTRIBUTING.md) · [第三方声明](NOTICE.md)
