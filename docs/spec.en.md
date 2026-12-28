# Qimo language specification V1.0.0

**English companion to revision 20261228** · Build `v1.0.0+build.20261228`

The [Chinese specification](规范.md) is authoritative if the texts differ. Section numbers correspond to its ten main sections. The [token grammar](契墨.ebnf) defines the syntax of source and expectation files. The examples preserve the Chinese spelling of keywords, types and commands.

| Question | Where to look |
|---|---|
| How do I run a program? | [English guide](guide.en.md), [commands](commands.en.md) and [diagnostics](诊断.en.md) |
| Where are the APIs? | [Standard library and syntax](reference.en.md) and [extension packages](extensions.en.md) |
| How does a program parse and type-check? | [Source and tokens](#2-source-and-tokens), [types and values](#3-types-and-values) |
| When is an argument read or written back? | [Evaluation](#4-evaluation), [contracts](#5-calls-contracts-and-write-back), [failures](#6-failures-and-resources) |
| Which decisions may change? | [Tables, expectations and workflows](#7-tables-expectations-and-workflows) |
| What can a host observe or restrict? | [Concurrency and memory](#8-concurrency-and-memory), [capabilities and targets](#9-capabilities-targets-and-interfaces), [migration](#10-conformance-and-migration) |

For names such as `版本` that can also refer to a command, `qimo 说明 版本 --词目 --en` selects the metadata field and `qimo 帮助 版本 --en` selects the command. The glossary includes contextual words. Inclusion alone does not reserve a name.

## 1 Scope and conformance

The user language covers `.qm` programs and `.qmc` expectations. The [native runtime implementation language](../内核/本机), generated instructions and private tool protocols are outside its grammar. *Must* states a conformance requirement. *May* grants implementation latitude. Limits below describe this build.

Implementations distinguish static rejection, acceptance, normal evaluation and execution that aborts. Given the same source, dependencies, arguments, environmental inputs and target, a deterministic program must produce the same values, observable effects in the same order, and the same success or failure. The error kind and the location that triggered it are observable. Tests normalize CRLF and LF on standard streams. Stack presentation, OS error wording, timing, scheduling, collector statistics and debugger metadata may vary.

A target must reject unsupported effects explicitly. An optimizer may fold constants, share immutable data, specialize code or omit a proven guarantee only if it preserves the observable behavior. It must preserve errors and must never add observable evaluations. A parser accepting the token stream leaves name resolution, typing, resource use, capabilities, table coverage and contracts to subsequent checks.

### Reading the examples

Each `qm` block below is a separate UTF-8 file. Save one as `example.qm` beside the Windows kit's `qimo.exe` and run `.\qimo.exe 运行 example.qm` in PowerShell. The first also has a separate test entry point, `.\qimo.exe 测试 example.qm`. The [portable runner](随行隔离.md) can run the same files.

~~~qm
权限（终端）
单位 册

函数 借出（库存：册，借阅：册） → 册
    要求 借阅 > 0册 且 借阅 ≤ 库存
    保证 结果 + 借阅 == 库存
{
    返回 库存 - 借阅
}

输出（借出（10册，3册））
测试 “全部借出” { 断言 借出（10册，10册） == 0册 }
~~~

The main program prints `7册`. The test borrows the entire stock. Replacing `3册` with `3` fails type checking with `E107`. Using `11册` instead violates `要求` on entry. Changing subtraction to addition in the original program violates `保证` on return. Both contract violations report `E301` at the respective clauses.

## 2 Source and tokens

### Files and names

- Read strict UTF-8 with one optional initial BOM. Source excludes U+0000. LF and CRLF terminate lines. The last line has a terminator even without a trailing newline. Source lines and columns start at one and count Unicode code points, including one position per tab. The language server uses zero-based lines and UTF-16 offsets.
- Outside strings, skip spaces, tabs, CR and U+3000. A `#`, `＃` or adjacent pair of ASCII slashes starts a comment through the end of the line. Append a `;` token to every line, including blank and comment-only lines. In the grammar, `间` permits zero or more separators and `隔` requires one or more.
- Use the longest recognized token. `令书` is one identifier. Separate `令` and `书` when declaring the latter. Names are case-sensitive. No phonetic, script-variant or Unicode normalization applies.
- An initial character may be an ASCII letter, underscore, U+3007, U+3400–U+4DBF, U+4E00–U+9FFF or a character classified as a letter. Decimal digits can also follow the first character. Embedded BOM and U+200B are invalid in names. For portability use the intersection of the [bundled character table](../内核/网字界.qm) and the [Windows classification](../内核/本机/正则.qm).
- The limits are 1,024 code points per identifier, 65,536 tokens and 8 MiB per line. The scanner reserves `末尾`. The following names are excluded from ordinary declarations. Other words have special meanings in context, including `失败还原` at the end of an operation header.

~~~text
令 常量 可变 结构 联合 单位 函数 操作 私有 枚举 流程 分辨 若 否则
返回 当 继续 跳出 接 任务组 使用 事务 发起 真 假 空 保证 要求 断言
结果 非 且 或 遍历 在 权限 测试 测试权限 判表
~~~

### Literals and symbols

Strings use pairs `"…"`, `'…'`, `“…”` or `‘…’`. Preserve their contents except for escapes. `\n`, `\r` and `\t` represent LF, CR and tab. The remaining escapes `\\`, `\"`, `\'`, `\”` and `\’` yield the escaped character. Invalid escapes, mismatched delimiters and multiline literals give `E101`. `字符（0）` can construct a zero character at runtime.

Fullwidth punctuation in symbol positions maps to its ASCII counterpart. The additional forms `【】。·×÷−→≤≥≠` map respectively to `[ ] . * * / - -> <= >= !=`. Recognize adjacent `-> != == <= >= << >>` before their components. `|>` and `▷` are equivalent.

Decimal integers contain one or more digits. A fractional part consists of a dot and one or more digits. An exponent uses `e` or `E`, an optional sign and digits, with a value from −4096 through 4096. Normalize fullwidth digits and exponent symbols. Without an exponent, the scanner supplies a decimal fraction as integer, dot and integer tokens.

1. A declared unit matching the entire suffix has priority. Otherwise `万` or `亿` shifts the decimal point right by four or eight places respectively when followed by one of the declared units `元 人 件 次 米 吨 份 个`. If the shifted number has no fractional part and the literal had no exponent, the result can be an integer.
2. A trailing `%` denotes a percentage before a comma, closing parenthesis, separator, multiplication, division, equality or relational operator, or end of input. After a fraction or exponent it can also precede plus or minus. Elsewhere `%` is remainder. A percentage shifts the decimal point left by two places before conversion.
3. Dates such as `1970年1月1日` use a four-digit Gregorian year from 0001 to 9999 and one or two digits for month and day. The value is an integer count of seconds at midnight UTC relative to 1970-01-01.

### Programs, imports and tests

The grammar starts at `程序` for a program or `约定文件` for expectations. Quoted terminals denote tokens. Juxtaposition means sequence, `|` means choice, square brackets mark optional parts, braces mark repetition and parentheses group terms. `?…?` names a lexical predicate. A newline or semicolon separates statements. The last statement can abut the closing brace. A binary operator can precede a line break where the grammar allows `间`. Tokens and call heads cannot be split arbitrarily.

A file can serve as an entry point. A project directory defaults to `主程序.qm` unless `契墨.json` sets `入口`. An optional `铭牌` (application metadata) occupies the first nonempty line of the entry file. A name and `版本` are required. The version has three or four decimal components in 0–65535. Author, copyright, description and icon are optional and unique. Icons must be project-relative ICO files. The host reads one regular-file snapshot of 22 bytes through 2 MiB. A single-source host missing the resource reports `E402`.

An `引入` occupies its own line. Resolve paths relative to the importing file and `@名` against installed project packages. Deduplicate resolved modules, reject cycles and complete the import graph before user code runs. `为` introduces a local qualifier for public names such as `界内.限额`. `私有` restricts functions, operations and constants to their declaring module. Missing modules, invalid paths, ambiguous names and mismatched locks reject the project.

Main and test entry points are separate. Ordinary execution skips `测试` blocks. Tests must work without running top-level application statements first.

## 3 Types and values

### Bindings and data

An expression has a static type in the environment of visible declarations, parameters and local bindings. Writability belongs to the binding. See the [built-in signatures](标准库.md) for the types of library calls.

| Form | Static rule |
|---|---|
| `令 x = e`, `令 可变 x = e` | Infer a single type from the initializer. Only the second binding is writable. Assignment preserves the type. |
| `令 x：T = e` | Check the initializer against `T`. Empty containers need enough context to determine the element type. |
| `列表[T]` | Elements have the same concrete type. Exclude `空`, resources and unhandled receipts. |
| `字典[T]` | Keys are text. A missing key yields the absent case of `可选[T]`. `取值` accepts a default of the element type. |
| `可选[T]` | `有值` and `缺值` represent presence and absence. |
| `回执[T]` | A *receipt* represents a recoverable outcome, either `成功（v）` with payload `T` or `失败（原因）` with a text reason. The expected receipt type determines the type of a failure. |
| `若`, `当`, `断言`, `要求`, `保证` | Require a Boolean. There is no implicit truth conversion of numbers, strings or containers. |
| `分辨` | Match an enum, workflow state, Boolean, union, option or receipt. Cover each case exactly once. Expression arms agree on one type. Statement arms contain blocks. |
| `返回 e` | The expression must match the declared result. An omitted result type means `空`. Every reachable normal path of a nonempty result must return explicitly. |

Parameter names, fields, type parameters and enum members must each be distinct within their declaration. Locals are block-scoped. Syntactic context distinguishes types, values, module qualifiers and fields. A `常量` can use earlier constants, literals, enum values, parentheses, negation, text concatenation and the integer operations `+ - * % & | ^`. Constant expressions cannot call arbitrary user code.

A `结构` (record) is identified by its declared name and type arguments. Supply every field exactly once. Declaration order determines field order. Direct required fields cannot force infinite construction. Lists, dictionaries or options can terminate recursion. An `枚举` is a finite named set. A `联合` carries a branch tag and all the fields of that branch. A match binds fields in declaration order, visible only in that arm.

Generic inference recursively collects constraints from concrete arguments. Each type parameter has one substitution throughout a call. Specify the type explicitly when necessary, as in `进度[元].待审`. Generic arguments exclude `空`, unhandled receipts and resources. `列表`, `字典`, `可选`, `回执` and `通道` each take one type argument. Receipts cannot contain receipts. In calls such as `解码`, `缺值`, `试枚举`, `读表为`, `查询为` and `查询流`, the compiler resolves type arguments statically. It also resolves field names in `改写`.

A `函数值[A，B]` describes a pure computation from A to B. With more arguments the last type is the result. `函（x：A）→ e` takes a read-only parameter and captures the values of the free variables it uses at creation time. Later assignments outside the closure leave those values unchanged. A closure cannot capture a resource. Operations with writable parameters cannot serve as callbacks or asynchronous tasks.

Ordinary signatures allow up to 90 parameters or fields. Declarations allow up to 32 type parameters and type recursion depths 0–24. Anonymous functions allow up to 31 parameters and 32 nesting levels.

### Numbers, dimensions and precision

| Type | Meaning |
|---|---|
| `整数` | Signed two's-complement 64-bit integer, −9223372036854775808 through 9223372036854775807. Unrepresentable arithmetic results abort. |
| `小数` | Finite binary64 value. An integer can be promoted only when exactly representable. Division by zero, infinity and NaN are errors. |
| `定点` | Constructed from decimal source text. Up to 38 significant digits and 18 fractional places. Arithmetic combines fixed-point or integral quantities. Use `舍入`, `约乘` or `约除` with explicit places and rounding mode for inexact results. |
| `单位` | A declaration introduces a new dimension. Addition, subtraction and comparison require matching dimensions. Multiplication adds exponents, division subtracts them, and matching units cancel. Code must supply conversion factors. |

Products of integer quantities stay integral, including compound dimensions. Addition, subtraction, multiplication and comparison of these quantities retain 64-bit integer precision with checked arithmetic. Ordinary integer `/` returns `小数`. Floating-point division and mixed floating-point arithmetic require exact promotion. `整除` truncates toward zero. A nonzero remainder has the sign of the dividend. Shifts use 64-bit patterns with counts 0–63 and arithmetic right shift. `~` complements an integer. `!` and `非` negate a Boolean.

~~~qm
权限（终端）
单位 米
单位 元
单位 件
令 面积 = 9007199254740993米 * 1米
断言 面积 - 9007199254740992米 * 1米 == 1米 * 1米
令 每件 = 约除（1元，3件，2，“五成双”）
输出（定点文本（每件，2），定点文本（定点（12.5%），3））
~~~

The two areas differ by one square metre, even above 2⁵³. The printed values are `0.33 0.125`. `五成双` rounds ties to even. `定点文本` formats a chosen number of places without a unit suffix. A fixed-point decision table imposes the additional scaled-integer limit in section 7.

### Equality and indexing

Comparable scalars compare by value. Text compares the actual character sequence. Byte strings compare bytes. `+` concatenates two texts or two byte strings. Equality recursively compares comparable records, lists, tagged unions and options. Dictionaries compare keys and their associated values. `空`, resources and pending receipts have no general equality operation.

Indices into text, byte strings and lists start at zero. A text element is a Unicode code point, which may be only part of a visible character. A byte string element is an integer from 0 to 255. `键集` and dictionary traversal order keys by their UTF-8 bytes.

## 4 Evaluation

From strongest to weakest, the precedence levels are postfix selection, indexing and calls, then unary prefixes, `* / %`, `+ -`, `<< >>`, `&`, `^`, `|`, `< <= > >=`, `== !=`, `且`, `或` and `▷`. Binary operators at the same level associate to the left. Prefixes apply from right to left. `=` binds or assigns in statements.

1. Evaluate an ordinary binary expression left to right, retaining the left value as it was. Skip the right side of `且` when the left is false, and of `或` when the left is true. Evaluate the subject of `分辨` once, then only the selected arm. Evaluate list elements once from left to right.
2. Resolve the callee first. Positional arguments precede named ones. Bind each formal exactly once. Evaluate ordinary arguments in **source order** before arranging them in parameter order. `x ▷ f（y）` evaluates `x` first and supplies it as the first ordinary argument of `f（x，y）`. Mutable arguments follow section 5.
3. For a write through a mutable local root, evaluate dynamic indices once each from left to right, then evaluate the right-hand side and update the root along that path. An out-of-bounds list access aborts. A dictionary write can add a key. Earlier value snapshots remain unchanged through nested records and containers.
4. `若` executes only the selected block. `当` checks its condition before each iteration. `遍历` takes a snapshot before entering. For a sequence, the two-name form binds the zero-based index and element. Dictionaries yield keys or key/value pairs. `范围（起，止）` includes the start and excludes the end.
5. `继续 n` continues and `跳出 n` exits the nth enclosing loop, counting outward from one. The default is one. An explicit depth must be a positive integer literal within the active loops.
6. `从 表 中 … 按 … 汇总 …` operates on rows of text. It can first filter for a column equal to a specified text, then group, sum and order the result. Missing columns and other data errors return failures.
7. Standalone expression statements must be calls. A receipt cannot be silently discarded.

### Stable sorting

`排序（列表）` returns a new list in ascending order for integers, floating-point values, Booleans, text, fixed-point numbers and quantities. `排序（列表，先于）` accepts a list with known, resource-free element type T and a pure function from two T values to Boolean. Evaluate the list and comparator expressions once, in that order. Empty and singleton lists never invoke the comparator.

~~~qm
权限（终端）
结构 订单（编号：文本，费用：整数）
令 单 = [订单（“A”，5），订单（“B”，3），订单（“C”，5）]
令 依费 = 函（甲：订单，乙：订单） → 甲.费用 < 乙.费用
令 已排 = 单 ▷ 排序（依费）
输出（已排[0].编号，已排[1].编号，已排[2].编号，单[0].编号）
~~~

This prints `B A C A`. Orders A and C cost the same, so A stays first among the tied items. The original list still starts with A. The comparator must define a strict weak order. It must be irreflexive and transitive, and equivalence defined by neither item preceding the other must also be transitive. The compiler checks type and purity. Ordering is unspecified if the comparator violates these laws. A failed assertion or contract in a comparison aborts execution. This build uses bottom-up merge sort with O(n log n) comparisons and O(n) auxiliary space, excluding the comparator's own cost.

## 5 Calls, contracts and write-back

A `函数` is pure. It may update local values during computation. An `操作` can perform declared effects and accept explicit mutable parameters. Contracts are pure Boolean expressions in a read-only parameter environment. A contract cannot call its own declaration recursively or form a cycle through other contracts.

### The call boundary

1. Evaluate ordinary arguments as in section 4. For each `可变 x` record only the local binding to update. It must be writable, of matching type and distinct from all other write-back bindings in this call. Fields, indexed elements, temporaries, resources and receipts are invalid here. Violations give `E115`.
2. **After all ordinary arguments finish**, read the current values of every recorded binding together to establish the parameters. Check `要求` preconditions in source order. Failure aborts before the body and before write-back.
3. Retain the entry parameter snapshot needed by the operation, then execute the body. `原值（e）` evaluates the pure expression `e` against that snapshot **when its postcondition needs it**. Short-circuiting still applies. Nesting `原值`, piping into it, reading a future result or snapshotting a resource is invalid.
4. On normal return evaluate the return expression, then exit inner scopes being left. A failure propagated with `接` follows this return path. If scope exit aborts, stop before postconditions.
5. Check the applicable `保证` clauses in source order. A violation aborts with `E301`. Only after all applicable clauses pass may the caller receive the returned value and the updated mutable parameters. Effects of evaluating ordinary arguments and effects already performed on external systems remain observable.

~~~qm
权限（终端）
操作 记次（可变 轨：整数，次：整数） → 整数 {
    轨 = 轨 * 10 + 次
    返回 次
}
操作 核对（可变 轨：整数，甲：整数，乙：整数） → 整数
    要求 轨 == 12
    保证 轨 == 原值（轨） + 1
{
    轨 = 轨 + 1
    返回 甲 * 10 + 乙
}
令 可变 序 = 0
令 值 = 核对（轨：可变 序，乙：记次（可变 序，1），甲：记次（可变 序，2））
输出（值，序）
~~~

The result is `21 13`. Although the outer call lists `轨` first, its value is read after both `记次` calls. They append digits 1 and 2 to `序` in source order. The precondition therefore sees 12. Named arguments bind `甲` to 2 and `乙` to 1. The body returns 21 and writes back 13. Omitting `可变` on the first actual argument gives `E115`. See the [call implementation](../内核/可变参数.qm) and [batch example](../工具/一致性/批单.qm).

### Which value is committed?

| Outcome | Applicable clauses and special names | Mutable parameters seen by those clauses and written back on delivery |
|---|---|---|
| Ordinary value | `保证` with `结果` bound to the value | Final values |
| `成功（v）` | `保证` with `结果` bound to the payload `v` | Final values |
| `失败（s）` | Only `保证 失败时` with `失败原因` bound to `s` | Final values |
| `失败（s）` with `失败还原` | Only `保证 失败时` with `失败原因` bound to `s` | All entry values, restored **before** the failure clauses |
| Abort or process exit | No further return checks | No normal delivery or write-back protocol |

`失败还原` can appear once on a synchronous operation with mutable parameters and a concrete receipt result, after any `需要` clause and before the first contract. Both directly returned and propagated failures restore the entry values.

~~~qm
权限（终端）
操作 扣减（可变 余：整数，数：整数） → 回执[整数]
    失败还原
    要求 数 > 0 且 余 ≥ 0
    保证 结果 == 余 且 余 == 原值（余） - 数
    保证 失败时 余 == 原值（余） 且 失败原因 == “不足”
{
    余 = 余 - 数
    若 余 < 0 { 返回 失败（“不足”） }
    返回 成功（余）
}
令 可变 库存 = 3
遍历 数 在 [4，2] {
    分辨 扣减（可变 库存，数） {
        成功（值） → { 输出（“成功”，值） }
        失败（因由） → { 输出（因由，库存） }
    }
}
~~~

The first debit exceeds the available stock. The output is `不足 3` followed by `成功 1`. Remove just `失败还原` and the first failure clause sees −1, so the guarantee itself aborts with `E301`. An operation designed to retain a failed attempt count can deliberately accept that write-back. The [complete loan example](../示例/整单出借.qm) covers both choices and a failure propagated from a nested function.

## 6 Failures and resources

The path and the interface type determine whether execution can continue. An error number appearing in a text reason cannot determine recoverability.

| Event | Control flow |
|---|---|
| Static rejection | No user call has begun. Correct the source, dependencies, permissions or target. |
| Failure receipt | Match with `分辨`, return a compatible receipt, or use `接 x = … 否则 原因 { … }`. The failure block must leave the current path. In a receipt-returning call, omitting the block propagates the failure. Section 5 governs the resulting normal return. |
| Absent option | Match absence or supply a default. Absence alone triggers no failure postcondition. |
| Resource open, transaction start or commit fails | Enter the supplied failure block. Without one, propagate where possible, otherwise abort. |
| Contract or assertion violation, invalid index, integer overflow, division by zero or unhandled child error | Execution aborts. Ordinary `接` cannot catch an abort. A task API that explicitly converts an error to a receipt lets the caller handle that receipt. |
| `终止`, `退出程序`, forced termination, memory or stack exhaustion | Inspect status and standard error from the host. Neither cleanup nor a complete traceback is guaranteed. |

### Diagnostics

`终止（编号，说明）` supplies text code and message with an empty file and coordinates zero. `终止（编号，文件，行，列，说明）` supplies explicit locations. Codes consist of uppercase E and three decimal digits. Coordinates range from 0 to 2147483647, where zero means unknown. Invalid fields abort with `E110`. A message containing punctuation, numbers or newlines cannot override explicit fields. With `诊断格式（2）` the main program emits one `qimo/check/1` JSON object. The one-argument `终止（说明）` retains the legacy text protocol.

`核词页` reports up to 24 lexical issues in source order, at most one per line, then aborts on errors. `词元页` returns a recoverable `回执[词页]`. For automation check process status, schema, diagnostic code and position. English-mode diagnostics can also include `originalMessage`. See the [diagnostic reference](诊断.en.md).

### Lifetimes and transactions

Databases, cursors, connections, listeners, streams and channels have lifetimes. Copying a handle still designates the same underlying object. Resources cannot escape a call by return, storage in ordinary containers, capture by closures or snapshots through `原值`.

- `使用 a = …，b = … { … }` opens resources from left to right. Each initializer can use earlier resources. If one fails, close those already opened in reverse order before entering failure handling. Reverse-order cleanup also applies at normal block exit and on `返回`, `跳出` and `继续`. `资源检查` applies stricter checks to manual lifetimes.
- `事务 库 { … }` uses an open database and cannot nest on that database. **Only reaching the end of the block naturally attempts a commit.** An early return, including a success receipt, a loop jump leaving the block or a propagated failure rolls back. Handling an ordinary business failure inside the block, such as a rejected integer conversion, still allows a commit.
- If `执行SQL` or `查询SQL` fails on the managed connection, the runtime marks the transaction for rollback. Even when the code handles the error and reaches the end, the transaction rolls back and takes its failure path. Run `qimo 测试 示例/调拨.qm` to check these cases in the [stock transfer example](../示例/调拨.qm).
- `失败还原` restores mutable parameter values. Database transactions govern database writes. A later failure cannot undo an earlier commit, a file write or a message already sent. External effects require their own recovery protocols.

## 7 Tables, expectations and workflows

### One decision at every input

`规则` uses `当 … 则 … 因 “…”`. `判表` uses `… → … 据 “…”`. Both declare the same kind of decision table with 1–64 distinct input columns. Each row must supply a nonempty reason.

| Input type | Domain |
|---|---|
| Enum | All declared members |
| `布尔` | `假` and `真` |
| `整数` or a single integral unit | All signed 64-bit values of that type |
| `定点 精度 p` or `定点[单位] 精度 p` | Every value whose product with 10ᵖ is exactly a signed 64-bit integer. The scale p must be declared and must lie in 0–18. |

Outputs may additionally be text. Boundaries and outcomes can use constants of compatible type. `任意` covers a whole axis. An enum or Boolean condition otherwise selects one member. For numeric axes `满`, `未满`, `超过` and `至多` mean ≥, <, > and ≤ respectively. `a 至 b` includes both endpoints. Convert open bounds using the adjacent representable tick without wrapping an extreme value.

Let D be the Cartesian product of the input domains. Each row defines a nonempty region formed from its column conditions. The regions must cover D and be pairwise disjoint. A gap gives `E201` and overlap gives `E202`. The unique matching row supplies the result, its `依据` (reason) and source location. Reordering rows confers no priority. `反推` finds regions producing a specified outcome under any supplied restrictions.

`保证 随 金额 不增` holds other inputs fixed and checks that the result never rises between consecutive legal ticks. `不减` and `不变` require nondecreasing and constant results. `每步变化不超过` bounds the absolute change per step. The Boolean order is false then true. Because a partition has a constant result, checking adjacent boundaries can suffice. A violated trend gives `E205`. The [shipping table](../示例/精确计费.qm) switches from a fee of `4.50元` to `0.00元` between `49.98元` and `49.99元`.

### Expectations and authorized changes

A separate `.qmc` file specifies results, optional reasons or trends. `守约` checks every point covered by an expectation. `严守` also requires result expectations covering every input of every table. A CSV of past decisions can measure impact. It cannot establish coverage.

For `变更 … --限改` compare two tables of matching signature. Let A be the union of disjoint authorized regions and C the set of inputs where the result or reason changes. All three checks must pass.

1. Every changed input lies in A.
2. Every input in A changes.
3. Each new result equals its authorized value. If the authorization omits the reason, preserve the old reason. Otherwise the new reason must match the specified one.

A mismatch gives `E206` with a witness or explanation. Comparison can split closed regions and test intersections. It must fail on budget exhaustion instead of sampling. This build allows at most 256 authorized regions and at most 2,097,152 old/new row pairs. Use `--禁止变化` to require no changes. See [the comparison algorithm](../内核/限改.qm).

For example, [this authorization](../示例/小书房/只改教师.qmc) permits a change to the period for a teacher borrowing an ordinary book. Its names and unit `天` (days) come from the [loan table](../示例/小书房/借期.qm).

~~~qmc
约定 借期（教师，普通书） == 60天 因 “教学备课”
~~~

Run this command from the Windows kit root.

~~~powershell
.\qimo.exe 变更 示例/小书房/原案.qm 示例/小书房 借期 --明细 示例/小书房/借阅.csv --严约 示例/小书房/借期.qmc --限改 示例/小书房/只改教师.qmc --json
~~~

In the `qimo/change/1` report, `cardinality` gives four possible inputs, one changed result, zero reason-only changes and three unchanged inputs. The changed region has `points` equal to `"1"`. Each closed intersection has as many points as the product of its inclusive axis lengths. Exact counts use decimal strings. A simultaneous value and reason change counts once as a result change. `counts.records` counts [CSV records](../示例/小书房/借阅.csv). Only `J002` changes, from `45天` to `60天`. Multiple loans with the same inputs could give many affected records for one changed point. When comparing source digests, check `source.scope` for what each tool hashed.

### Workflows

A `流程` is a finite state graph with one start, at least one terminal state and at least one transition. Each state/action pair has at most one successor. Terminal states have no outgoing transitions. Every state must be reachable from the start and have a path to some terminal state. An action sequence may still loop.

`推进` returns a receipt containing the successor or a failure reason. The caller decides whether to store the successor. `回放` starts at the initial state and stops at the first illegal transition. `最短路径` counts transitions. Invalid definitions or replay can report `E204`.

## 8 Concurrency and memory

### Visibility

Within a task, evaluation order follows section 4. *Happens before* is the transitive closure of that order and the following relations. Launch order alone gives no order for effects in separate tasks.

| Event | Visibility guarantee |
|---|---|
| `发起` (spawn) | Argument values and captured values precede their first use by the child. After spawning, the parent may update its own bindings. |
| Completion | Producing a result precedes its retrieval by `等待`. Further ordinary waits return the cached value. A true `就绪` or a task selected by `先完成` establishes completion only for that task. A timeout establishes no such ordering. |
| Channel handoff | Enqueue precedes the corresponding dequeue. One channel delivers queued messages FIFO. Close precedes observing a closed, drained queue. A select inherits only the message actually received, or the relevant closures if it observes all channels closed. |
| Group exit | Normal exit collects all children before the enclosing code continues. Children cannot outlive their group. |

~~~qm
权限（终端）
函数 取首（列：列表[整数]） → 整数 { 返回 列[0] }
令 可变 数据 = [7，8]
任务组 本批 {
    发起 甲 = 取首（数据）
    数据[0] = 9
    输出（等待（甲），等待（甲），数据[0]）
}
~~~

The output is `7 7 9`. The child sees the input at spawn, the second wait reuses the result and the parent sees its own update. On native Windows each worker owns its value stack, heap, object list, collector state and handle table. Cross-heap transfer copies a snapshot, preserving sharing within that transfer. Tasks can borrow channels bound outside the group. Files, databases and network peers remain shared external state. Order conflicting effects explicitly. Fairness between competing senders or ready channels is unspecified.

### Structured tasks and scheduling

`任务组` requires a context permitting operations. `发起` binds a task handle. Task handles, groups and other resource handles have no portable text representation. Direct use with `输出` or `文本` is a static error (`E302`). For an integer task, use `输出（等待（甲））` to print its result. An ordinary `等待` reports child aborts to the caller. Normal group exit collects outstanding tasks in spawn order and propagates the first error encountered. A child returning an uncollected failure receipt cannot be silently ignored.

- Native Windows allows 4,096 cumulative launches per group, 128 uncollected tasks per spawning thread and 32 simultaneously running task threads per process. Group time limits are 0–60,000 ms. Cancellation is cooperative at safe points and interruptible waits. Blocking host calls may delay it.
- A channel holds 1–65,536 messages of a transferable type. After close it rejects new sends and delivers queued messages before reporting closure. The selected API defines timeout and failure behavior. See the [channel example](../示例/任务组.qm).
- On Windows, `并行度（）` clamps the processor count to 1–8. A nonempty `QIMO_JOBS` must be one digit from 1 to 8 and can lower that value. Automatic mapping may run serially below 4,096 items, on a worker, or at suggested parallelism below two. Explicit parallel calls use their own limit of 1–8. Ordinary spawns are independent of the suggestion. Result lists preserve input order.
- WASI and the Linux and macOS standalone terminal targets report parallelism one. Pure map and reduction run sequentially. Pure tasks save arguments at spawn and compute once at first wait or group exit. Linking rejects operation tasks, channels, deadlines and parallel entry points requiring unavailable host operations.
- The explicit portable file sandbox also supports `并行执行` and `并行试执行` sequentially in input order with a requested limit of 1–8. Operations in such a batch cannot read standard input or exit the process directly. The first failure is reported with its one-based input position. Later items are skipped. On native Windows later tasks may already have started.

The Windows [race checker](并发排查.md) observes specified file accesses in one execution. It reports `E322` for unordered accesses to the same path when at least one intends to write, and `E323` for incomplete observation. A clean run cannot establish safety for other inputs, path aliases or external processes.

### Storage and reclamation

Liveness follows reachability from the current task. Implementations can share immutable snapshots and separate them on write. Windows uses mark-and-sweep collection, pausing the current heap. `主动回收（）` requests collection. `内存统计（）` reports the current thread's managed heap. Cumulative allocations count successful requests without subtracting frees. Cumulative collection counts sweep releases. Post-collection bytes describe the latest sweep, initially zero. Measuring can itself allocate.

The native Windows default managed limit is **512 MiB per heap**. At initialization, `QIMO_HEAP_MIB` accepts a decimal integer from 16 through 4096. `QIMO_TASK_HEAP_MIB` accepts the same range and can only lower the worker limit, including nested and partitioned work. Serial execution on the caller uses the caller's heap. The limit excludes OS resources, executable images and other heaps. Managed allocation beyond the limit gives `E316`. AppContainer reconstructs validated limits in an isolated environment. Invalid parallelism is represented there as zero and `并行度（）` reports `E302`. WASI uses module linear memory. The portable runner withholds the host environment.

A new process or Wasm instance obtains a random 128-bit dictionary key for its internal 64-bit SipHash-1-3 bucket hashes. Neither hash placement nor object addresses are observable language state. Persisted content digests exclude these values and thread identifiers. Iteration still uses the key order in section 3.

## 9 Capabilities, targets and interfaces

### Static effects

The capability set is `文件` (files), `终端` (terminal), `窗口` (windows), `数据库` (databases), `网络` (network), `时钟` (clock), `删除` (deletion), `进程` (processes) and `密码服务` (cryptographic services). For each operation and each of the main and test entry points, take the union of direct effects and effects reachable along call edges until the sets stabilize. A branch remains relevant even if today's input does not select it.

`权限`, `测试权限` and `需要` declare ceilings for the main entry, test entry and operations respectively. Inferred effects must be subsets of the corresponding ceilings. Ordinary checking may infer omitted ceilings, except that top-level deletion and process capabilities require explicit declarations. `严查` requires a declaration for each effectful entry or operation. Pure functions require an empty effect set and obey the restrictions on operation calls. A violation can report `E304`. See [the capability analysis](../内核/权限.qm).

### Host boundaries

Declaring capabilities grants no OS access by itself. Unsupported operations or unavailable isolation must produce an explicit failure, usually `E305`. `目标` predicts target support. Building the target checks the actual operations used. See the [entry-by-entry catalog](目标清单.md).

| Host or output | Execution boundary |
|---|---|
| Windows native `运行` and `测试` | Default AppContainer isolation permits at most temporary workspace files, terminal, database, clock and cryptographic services. Failure to start isolation is an error. `运行 --受信 项目` and `测试 --受信 项目` explicitly authorize native access for reviewed code. A generated EXE launched directly runs with the caller's OS rights. |
| Ordinary `网编` terminal module | WASI Preview 1 imports `fd_read`, `fd_write`, `proc_exit`, `args_sizes_get`, `args_get` and `random_get`. The portable runner mounts no host directory. Startup randomness is internal and grants no application capability. A failed random source stops execution with `E324`. |
| `原编` standalone terminal application | Linux x64 or ARM64 ELF, or macOS ARM64 Mach-O. Unavailable language operations such as file or network access are rejected. The OS loads the binary directly, without a WASI sandbox. |
| `沙箱` with explicit files | `--带入` stages named input files. On success `--取回` can deliver one selected regular file to a fresh host path. The portable in-memory file area uses a private module interface. Timeouts, nonzero exits and unfinished write streams prevent delivery. |
| `刻印` single-table artifact | All four portable tools, the native Windows tool and `qimoc` can emit a Windows x64 executable, a Windows x64 DLL or a standalone Wasm module requiring no WASI imports. For the DLL and Wasm forms, ABI 1 exposes `qimo_match`. Signed 64-bit arguments follow declaration order. The 32-bit result is a one-based row number, or zero for invalid input. [Host examples](guide.en.md#call-the-table-from-another-language) show how to read values and reasons. |

The [file sandbox](隔离文件.md) accepts up to 64 regular inputs totaling 16 MiB and one output up to 16 MiB. Program arguments name the staged files inside the sandbox. The portable file area allows up to 256 names, 256 streams and 32 MiB of stored and pending file contents. The default timeout is 15 seconds. `--超时` accepts 100–120000 milliseconds.

`读入块（上限）` accepts a limit of 1–1,048,576 bytes and consumes any bytes buffered by prior line input first. Short reads are possible. A successful empty byte string means end of input. Invalid limits, child-task reads and host read failures return failure receipts. A chunk may split a UTF-8 character.

`安全随机`, `密封` and `开封` require `密码服务` on native Windows or in the portable file sandbox. The sealed representation uses AES-256-GCM with a 32-byte key, a 12-byte random nonce followed by ciphertext and a 16-byte authentication tag. Authentication failure must release no plaintext. See [service limits and associated data](密码服务.md).

### Compatibility boundaries

Check both the process exit status and the format identifier. A successful self-build establishes no general compatibility of intermediate representations.

| Interface | Scope |
|---|---|
| `契墨.lock` and `包/依赖.lock` | The project lock records imported sources and, if present, the dependency graph digest. The dependency lock records the resolved graph and digests. Recheck with `核包` after reinstalling. |
| [Signed index](索引安全.md) Format 3 | Revision, issue and expiry times, key handoff chain and root identity. Remote mirrors share the highest accepted revision for a root. Local indexes are also separated by path. |
| `.契单.md` | Acceptance, source and build record. Preserve signed bytes exactly. |
| `qimo/check/1`, `qimo/change/1`, `qimo/targets/1` | Check status and diagnostics, table changes and evidence, or separate main and test target capabilities. |
| `qimo/version/1`, `qimo/portable/1` | Native and portable tool identity respectively. |
| `qimo/ir/2` | [Read-only semantic report](显式IR.md) of calls, blocks, state chains and predecessors. |
| `QIMOPE06` | Current Windows build record. Main and test permissions each use two bytes. `审阅` can also read `QIMOPE05` and legacy `QIMOPE02` through `QIMOPE04`. The latter have only eight permission bits and cannot recover the ninth. Rebuild and sign again for cryptographic services. |

[Compatibility snapshots](行为兼容.md) version 2 record declarations. Version 3 records rules and optional terminal samples. Version 4 records rules and inline file samples with output digests. `接口快照 … --行为` captures a baseline. `兼容 … --行为` compares it with a new project. Distinguish matching declarations, equivalent rules across an entire domain and agreement on chosen samples. A sample establishes behavior only for its inputs.

## 10 Conformance and migration

### Evidence for implementers

| Property | Reproducible material |
|---|---|
| Reachable productions, accepted and rejected examples | [Grammar checker](../工具/文法核验.cjs) reading the [token grammar](契墨.ebnf) |
| Evaluation order, named arguments, snapshots and failure write-back | [Batch source](../工具/一致性/批单.qm) and [independent business model](../工具/语言验收.cjs) |
| Numeric boundaries, nested writes, closures, expected aborts | [Differential testing](组合差分.md) and [integer reference comparisons](../工具/语义差分.cjs) |
| Encoding, streams, tasks and execution targets | [Cross-platform checks](../工具/跨平台验收.cjs) and [integration tests](../工具/集成回归.cjs) |
| Table coverage, counts and authorized changes | [Independent table verifier](独立核规.md) and [cross-target comparisons](../工具/核规/差分.cjs) |
| Control flow, call frames and compiler construction | [IR checks](../工具/IR验收.cjs), [execution traces](../工具/控制流验收.cjs) and [independent bootstrap](../工具/异源自举.cjs) |

The [verification record](验证.md) describes the coverage of this build. Windows and WASI share the current front end. The older QVM covers a subset predating the new write-back semantics. The bootstrap interpreter implements the subset needed to build the compiler. The independent rule verifier covers static table declarations. No second independent compiler implements this whole revision.

### Upgrading to revision 20261228

Code that passes resource handles, task groups or task handles directly to `输出` or `文本` now fails with `E302`. Wait for the result or log a separate business identifier. [The specification check](../工具/规范验收.cjs) exercises all six examples, the documented rejections and the handle rules.

- **Arithmetic and proofs.** Integer compound quantities retain precision in arithmetic and comparisons. WASI rejects inexact promotion of the maximum signed integer. Specify rounding when an earlier result depended on it. The proof checker now distinguishes the left side of a pipeline from the complete postcondition. Rebuild and retest programs compiled with `--证明跳过`. See [static proofs](静态证明.md).
- **Data and tools.** `取JSON` preserves number spellings in the selected subtree. `取JSON文本` can extract a text field beside numbers outside machine range. Typed decoding still checks the target type. Default sorting and `数量` support compound dimensions. The portable tool checks entry icons. Failed JSON requests to `体检`, `中间码` and `目标` report `qimo/check/1` diagnostics.
- **Hosts and delivery.** Supply `random_get` in custom WASI hosts. Review uses of `公网读取` and the optional seventh argument of `网页请求` for the public-network restrictions described in the [library](标准库.md). Rebuild affected applications, review their records and sign the new bytes. Follow the [index migration notes](索引安全.md) for package distribution.

### Projects predating revision 20261227

- Existing operations keep their write-back behavior unless explicitly marked `失败还原`. Recheck failure-path guarantees when adopting that modifier. Existing one-argument `排序` remains available alongside custom comparison.
- Use `--限改` for authorized regions. Strict readers of change reports must accept the added exact cardinalities, per-region point counts and row numbers. The independent verifier expects a complete report for this build.
- Run and test commands now default to isolation. Stage files explicitly. For a reviewed Windows application that needs original working-directory access, interactive desktop windows or networking, see the [trusted execution syntax](命令参考.md). The previous declaration and terminal baselines remain readable.

Each new specification or grammar revision requires positive and negative examples, a compatibility assessment, migration guidance and a new revision identifier. Keep published tags and artifacts immutable. See the [release procedure](发布.md).
