# 在 Go 程序中调用契墨规则表

本包使用 [portable/go.mod](../go.mod) 已固定的 wazero。宿主只需 Go 1.26 或更新版本，无需 CGO，也无需在业务服务器上安装契墨。先在构建环境用可信的契墨工具把规则表刻印成 `.wasm`，再把已核实的字节交给 Go 服务。同一张表可以服务多个 goroutine。

## 用一分钱验证免邮线

从仓库根目录执行。以下示例使用 [精确计费.qm](../../示例/精确计费.qm)，假设 `qimo` 在 PATH 中。每次刻印请使用新文件名。

```sh
work=$(mktemp -d)
qimo 刻印 示例/精确计费.qm 寄费 "$work/寄费.wasm"
```

将下面的程序保存为 `$work/main.go`。

```go
package main

import (
    "context"
    "fmt"
    "log"
    "os"

    "github.com/pugyy/qimo-lang/portable/rules"
)

func main() {
    if len(os.Args) != 2 {
        log.Fatal("请给出已核实的寄费.wasm 路径")
    }
    if err := run(os.Args[1]); err != nil {
        log.Fatal(err)
    }
}

func run(path string) error {
    data, err := os.ReadFile(path)
    if err != nil {
        return err
    }
    ctx := context.Background()
    table, err := rules.Open(ctx, data)
    if err != nil {
        return err
    }
    defer table.Close()

    a, err := table.DecideText(ctx, "邮寄", "49.98")
    if err != nil {
        return err
    }
    b, err := table.Decide(ctx, 1, 4999)
    if err != nil {
        return err
    }
    for _, d := range []rules.Decision{a, b} {
        fmt.Println(d.Row, d.Value, d.Reason)
    }
    return nil
}
```

在 `portable` 目录运行，以便 Go 找到子模块。

```sh
cd portable
go run -mod=readonly "$work/main.go" "$work/寄费.wasm"
```

```text
2 4.50元 未满 49.99 元，收取寄费
3 0.00元 书款满 49.99 元免邮
```

Windows PowerShell 7 也可使用同一份 Go 程序。先在仓库根目录运行前两行，再把程序保存到 `$work/main.go`，继续执行余下的命令。

```powershell
$work = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString('N')))
qimo 刻印 示例/精确计费.qm 寄费 "$work/寄费.wasm"
Push-Location portable
go run -mod=readonly "$work/main.go" "$work/寄费.wasm"
Pop-Location
```

已有 Go 工程可以在自己的 `go.mod` 中用 `replace` 指向本地可信检出的 `portable` 目录。下面以契墨仓库与业务工程同级为例。在业务工程中加入上述导入后，再执行 `go mod tidy`。

```go
require github.com/pugyy/qimo-lang/portable v0.0.0
replace github.com/pugyy/qimo-lang/portable => ../qimo-lang/portable
```

## 输入、结果和生命周期

`table.Metadata()` 返回独立副本。按 `Inputs` 的顺序给出所有列，`Scale` 与 `OutputScale` 只有在定点类型上才有值。下面两种入口可按调用选择，每次调用统一使用一种。

| 列 | `DecideText` 中的字符串 | `Decide` 中的 `int64` |
| --- | --- | --- |
| 枚举 | `"邮寄"` | `Items` 从零开始的序号，本例为 `1` |
| 布尔 | `"假"`、`"真"` | `0`、`1` |
| 整数或整数单位 | `"-9007199254740993"` | `-9007199254740993` |
| 定点，精度 2 | `"49.9"`、`"49.99"` | `4990`、`4999` |

十进制文本只接受可选的负号、ASCII 整数部分和可选的小数部分，不附单位。定点数按声明的 0 至 18 位精度向右补零，多给小数位、使用指数记法或刻度超出有符号 64 位范围都会被拒绝。不要先通过 `float64` 转换金额。返回的 `Row` 从 1 开始，`Value` 和 `Reason` 都是该行元数据的原文，保留单位、小数位和换行。

- 服务启动时打开一次，传入每次请求自己的 `context.Context`。并发调用共享编译结果，实例按需创建，最大并发实例数为 `min(GOMAXPROCS, 16)`。等待空闲实例时也响应取消。取消或出错的执行实例会被丢弃。
- 退出时调用 `table.Close()`。它会等待已进入的查询结束，再释放全部实例和运行时。可以重复关闭。请共享 `*rules.Table` 指针。
- 用 `errors.Is` 区分 `rules.ErrInput`、`rules.ErrClosed`、`rules.ErrInvalidModule`、`rules.ErrDigestMismatch`、`context.Canceled` 和 `context.DeadlineExceeded`。输入有误时不返回规则结果。

## 信任边界

仅加载自行刻印或已核实来源的代码。部署清单若提供独立可信的文件摘要，可把示例中的打开操作改为 `rules.OpenSHA256(ctx, data, expectedHex)`。它会在加载前核对整份字节与 64 位十六进制 SHA-256 字符串，大小写均可。随文件一起从未知来源取得的摘要不能证明发布者身份。

本包检查当前 ABI 1 的纯刻印布局。唯一的导出函数为 `qimo_match`，接受 1 至 64 个 `i64`，返回一个 `i32` 行号。仅允许刻印生成的条件比较、分支和顺序行号，不接受导入、内存、启动段、其他函数或额外区段。行号 0 代表输入无效。宿主读取唯一的 `qimo` 元数据段，检查签名、行数与精度。规则的业务含义、覆盖和约定应在可信构建阶段检查。加载器不会重新证明这些性质，也不提供处理任意上传文件的沙箱。

## 运行测试

在 `portable` 目录执行 `go test -mod=readonly -count=1 ./rules` 可运行无需契墨工具的单元测试。再把环境变量 `QIMO_IMPRINT_TOOL` 设为本机原生版或随行版可执行文件的绝对路径，便会额外刻印并核对[借期](../../docs/借期.qm)及其[约定](../../docs/借期.qmc)、寄费，以及分别覆盖第 64 列和第 65 行的临时规则表。

```sh
QIMO_IMPRINT_TOOL=/absolute/path/to/qimo go test -mod=readonly -count=1 -v ./rules
```

```powershell
$env:QIMO_IMPRINT_TOOL = (Get-Command qimo.exe).Source
go test -mod=readonly -count=1 -v ./rules
```
