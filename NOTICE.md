# 契墨 Qimo · 版权与第三方声明

**© 2026 DXK（[pugyy](https://github.com/pugyy)）**　·　[官方仓库](https://github.com/pugyy/qimo-lang)　·　[版权与许可协议](LICENSE)

本项目源码公开，供个人按协议非商业学习、教学、研究和评估。作者仅就自己享有权利的部分授予许可。原有第三方许可和版权声明继续有效。

## 汉字读音

`第三方/pinyin-data` 随附 [pinyin-data](https://github.com/mozillazg/pinyin-data) 0.16.2 的 [MIT 许可原文](第三方/pinyin-data/LICENSE)和[来源及原始文件摘要](第三方/pinyin-data/source.txt)。契墨按汉字保留第一个读音，共 44,440 条。多音字的读音不会随上下文改变。

完整包中的 `内核/字音表.qm` 包含读音数据和许可文本。浏览器研习台可从「版权与许可」查看。使用读音表的本机程序可用 `--qimo-licenses` 显示声明。

## 版本范围

[协议第七条](LICENSE)同时涵盖早期版本曾使用的第三方材料。这份 V1.0.0 的 Windows 开发包和离线研习台已移除 Go 运行时、wasm_exec.js 和 bflat 工具包。早期制品仍需查阅其随附声明。原生程序使用 Windows 提供的系统组件。

欢迎分享[官方发布页](https://github.com/pugyy/qimo-lang/releases/latest)。请保留作者署名和项目出处，未经书面许可请勿重新上传安装包、镜像或修改版。

## 随行终端宿主

Windows、Linux 和 macOS 随行版使用 Go、wazero、golang.org/x/sys 和 golang.org/x/crypto。构建时直接从契墨源码生成前端，随行仓库使用 Argon2id 派生私钥加密所需的密钥，见[许可与声明](portable/THIRD_PARTY.md)。Windows 自举工具、工作台和独立 WASI 产物无需安装该宿主。

## VS Code 可选扩展

编辑器扩展以 [package-lock.json](编辑器/VSCode/package-lock.json) 固定依赖。VSIX 的各个依赖目录都带有原许可，包括 Microsoft 的 vscode-languageclient、vscode-languageserver-protocol、vscode-jsonrpc、vscode-languageserver-types、vscode-languageserver-textdocument 及第三方 minimatch、brace-expansion、balanced-match、@isaacs/nonrecursive-glob-match、semver。封装器验证源码归档摘要，保留各包自己的 MIT、Blue Oak 或 ISC 许可。VS Code 本身单独获取。

## 离线页面验收

[浏览器回归](工具/浏览器/验收.cjs)在独立的测试环境使用 Playwright Core 1.57.0（Apache-2.0），版本与完整性摘要见[依赖锁](工具/浏览器/package-lock.json)。两个页面本身只使用浏览器接口。发布附件不含 Playwright 或浏览器程序。
