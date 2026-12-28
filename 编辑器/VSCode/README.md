# 契墨 · Qimo

打开一份 `.qm`，把光标放到规则名上，编辑器会显示参数、返回类型和出处。选择规则上方的 **分析规则**，可以从结果反推条件。选择 **比较旧稿**，可以核对每个输入区域里结果和依据分别发生了什么变化。

## 安装

1. 从 [契墨发布页](https://github.com/pugyy/qimo-lang/releases/latest) 下载本机工具链和 `Qimo-VSCode-1.0.0.vsix`，核对发布摘要。
2. 打开扩展视图，在「…」菜单中选择「从 VSIX 安装」。也可运行 `code --install-extension Qimo-VSCode-1.0.0.vsix`。
3. 打开本机已审阅的工作区。运行命令「契墨 · 选择编译器」，选择 Windows 原生版或对应本机的随行版提供的 `qimo.exe` 或 `qimo`。若已放入 PATH，可直接打开示例。最低构建号为 20261227。此处要选择带语言服务的 `qimo`，独立终端编译器 `qimoc` 只处理标准流。

扩展只在受信任的工作区启动编译器。选择的路径存在用户级设置 `qimo.executable`，不接受工程指定的可执行路径。勾选 `qimo.englishDiagnostics` 可切换英文诊断，并让内置补全、悬停和签名帮助使用英文解释。关键词和项目中的自定义名称仍按源码显示。切换工具后如需重连，运行「契墨 · 重启语言服务」。

## 看一次规则变化

打开 [运费示例](https://github.com/pugyy/qimo-lang/tree/main/示例/规则审稿) 的 `候选.qm`，保存后选择「比较旧稿」，点选 `原方案.qm` 和「列出全部变化」。会员消费 50 至 79 元时，运费从 5 元变成 0 元。满 80 元的会员仍然免邮，依据改成了新门槛。还可以选择「生成可复测的变化样本」或读取 `.qmc` 允许范围进行检查。结果在「契墨 · 检查与审阅」中显示，不会写入项目。

- 输入 `fn`、`rule`、`restore`、`test`，可插入带约定的函数、完整判表、失败还原操作和测试。
- 编辑中的 `.qm` 文件支持增量诊断、补全、签名、格式化、定义、折叠、引用、工作区查找。F2 对函数、操作、规则和判表提出跨文件改名，复查全部受影响文稿后由编辑器应用。锁定包须按发布流程更新。
- 导入的模块改名或改回后，仍打开的主稿会收到新诊断。编辑器也会监听工作区内的 `.qm`、`契墨.json`、依赖锁文件和入口铭牌的 `.ico` 图标。源码优先使用编辑缓冲，图标始终从磁盘校验。图标损坏会提示 E402，修复后提示会自动消失。
- `.qmc` 文件提供语法着色。手动执行的检查、契单、目标、规则比较、测试与调试读取已保存的源码。存在未保存的契墨文稿时请先保存。测试使用工具链的默认隔离方式。
- Windows 原生版可在 `.qm` 里设置断点，按 F5 调试当前文件。扩展始终使用 AppContainer，需本机窗口或网络的程序不能由此入口启动。随行版提供语言服务和隔离测试。

### 主线程调试

右击行号添加条件断点，例如 `借阅 > 0册 且 库存 >= 借阅`。命中次数可填 `3`、`>= 3` 或 `% 3`，分别表示第 3 次、从第 3 次开始或每 3 次暂停。调试期间可以再增删断点。停下后，展开变量查看字段和列表元素，或在监视窗口输入 `库存 - 借阅`。求值只读，不能调用用户函数。F10 单步跳过，F11 步入，Shift+F11 步出。

启动配置使用 `program` 指定本机文件、`args` 传递参数、`test` 选择测试入口。省略 `stopOnEntry` 时，有断点就运行至断点，无断点就停在入口。设为 `true` 可强制停在首条语句。用 `"stdin": "第一行\n第二行\n"` 提供最多 1 MiB 的输入，读完后程序收到 EOF。

本扩展不含编译器。语言服务通过本机标准输入输出连接，审阅不向网络上传源码。客户端随附依赖的许可证位于各自的 `node_modules` 目录，契墨本身适用项目许可协议。

## English

Install the VSIX and select the absolute path to `qimo` in the user setting `qimo.executable`. Open a trusted local workspace and enable `qimo.englishDiagnostics` for English guidance. The extension supports editing, symbol navigation, checked renames and rule comparisons on Windows x64, Linux x64 and ARM64, and macOS ARM64. The bundled client starts the local language server over stdio. Interactive debugging requires the native Windows toolchain. [Language guide](https://github.com/pugyy/qimo-lang/blob/main/README.en.md).
