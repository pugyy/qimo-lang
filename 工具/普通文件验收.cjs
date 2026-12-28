// Windows 原生运行库的普通文件接口。只在本次临时目录内准备、读取和核对文件。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')

const tool = path.resolve(process.argv[2] || 'qimo.exe')
const forbidden = [
    '试读（路）', '试读原文（路）', '试读字节（路）', '文件摘要（路）', '读二进制（路）', '探读（路）',
    '试建（路，“文本”）', '试建字节（路，“00”）', '新建二进制（路，字节串（[255]））',
    '试存（路，“替换”）', '比较保存（路，“”，“比较”）', '探写（路）'
]
// 固定的操作名来自此文件，所有路径经标准输入传递。
const checks = forbidden.map((call, i) =>
    '    分辨 ' + call + ' {\n' +
    '        成功（误） → { 终止（“第 ' + (i+1) + ' 项应拒绝 ” + 路） }\n' +
    '        失败（因） → { 断言 长度（因） > 0 }\n' +
    '    }').join('\n')
const program = `权限（文件，终端）
结构 路组（通过：列表[文本]，拒绝：列表[文本]）
操作 探读（路：文本） → 回执[布尔] 需要（文件） {
    使用 输入流 = 打开读流（路） { 返回 成功（真） }
}
操作 探写（路：文本） → 回执[布尔] 需要（文件） {
    使用 输出流 = 新建写流（路） { 返回 成功（真） }
}
操作 读回（路：文本） → 回执[文本] 需要（文件） {
    使用 输入流 = 打开读流（路） {
        接 块 = 读块（输入流，4096）
        返回 解码UTF8（块）
    }
}
操作 写流并提交（路：文本） → 回执[布尔] 需要（文件） {
    使用 输出流 = 新建写流（路） {
        接 数目 = 写块（输出流，字节串（[255，0，1]））
        断言 数目 == 3
        返回 完成写入（输出流）
    }
}
接 原 = 标准输入（） 否则 错 { 终止（错） }
接 组 = 解码（原，路组） 否则 错 { 终止（错） }
遍历 路 在 组.通过 {
    断言 文件种类（路） == “文件” 且 存在（路）
    接 稿 = 试读（路） 否则 错 { 终止（错 + 路） }
    接 块 = 读回（路） 否则 错 { 终止（错 + 路） }
    接 原块 = 读二进制（路） 否则 错 { 终止（错 + 路） }
    接 摘 = 文件摘要（路） 否则 错 { 终止（错 + 路） }
    断言 稿 == “格式🌊” 且 块 == 稿 且 原块 == 编码UTF8（稿） 且 摘 == SHA256（稿）
}
遍历 路 在 组.拒绝 {
` + checks + `
}
接 文本好 = 试建（“新建.txt”，“一”） 否则 错 { 终止（错） }
接 替换好 = 比较保存（“新建.txt”，SHA256（“一”），“二”） 否则 错 { 终止（错） }
接 存好 = 试存（“新建.txt”，“三”） 否则 错 { 终止（错） }
接 二进制好 = 新建二进制（“字节.bin”，字节串（[0，255，0]）） 否则 错 { 终止（错） }
接 流好 = 写流并提交（“流.bin”） 否则 错 { 终止（错） }
断言 文本好 且 替换好 且 存好 且 二进制好 且 流好
输出（“通过”，长度（组.通过），长度（组.拒绝））
`

function run(exe, args, input) {
    const r = spawnSync(exe, args, {
        cwd:root, input, encoding:'utf8', timeout:30000, windowsHide:true,
        env:{...process.env, TEMP:root, TMP:root, LOCALAPPDATA:root}
    })
    if (r.error) throw r.error
    assert.equal(r.status, 0, r.stdout + r.stderr)
    return r.stdout.trim()
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-disk-'))
const tmp = (...parts) => path.join(root, ...parts)
try {
    const source = tmp('读写.qm'), probe = tmp('probe.exe')
    fs.writeFileSync(source, program)
    run(tool, ['构建',source,probe])
    fs.mkdirSync(tmp('成员'))
    const file = tmp('普通.txt')
    const 通过 = ['普通.txt','./普通.txt','成员/../普通.txt',file,path.toNamespacedPath(file)]
    fs.writeFileSync(file, '格式🌊')
    for (const name of ['空 格.资料.txt','成员/🌊.txt','console.txt','com10.log','配件.NUL','成员/auxiliary.txt']) {
        fs.writeFileSync(tmp(name), '格式🌊')
        通过.push(name)
    }
    const 拒绝 = [
        '', '普通.txt\0误', '普通.txt:其他流', '成员', '成员/', '文件.', '文件 ',
        'CON', 'con.txt', 'conin$', 'ConOut$', 'nul', 'NUL.tar.gz', 'aux .txt', 'PrN',
        'COM1', 'COM9.csv', 'COM¹.qm', 'Lpt2', 'LPT².bin', '成员/LPT³.txt', '成员/NUL',
        '\\\\.\\NUL', '\\\\.\\pipe\\qimo-unavailable', '\\\\localhost\\pipe\\qimo-unavailable',
        '\\\\?\\UNC\\localhost\\pipe\\qimo-unavailable', '\\\\?\\NUL', 'a*', 'a?'
    ]
    let symlink = false
    try {
        fs.symlinkSync(file, tmp('链接.txt'), 'file')
        拒绝.push('链接.txt')
        symlink = true
    } catch (error) {
        if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    }
    fs.symlinkSync(tmp('成员'), tmp('目录链接'), 'junction')
    拒绝.push('目录链接')
    const before = fs.readdirSync(root).sort()
    assert.equal(run(probe, [], JSON.stringify({通过,拒绝})), '通过 ' + 通过.length + ' ' + 拒绝.length)
    assert.deepEqual(fs.readdirSync(root).sort(), [...before,'新建.txt','字节.bin','流.bin'].sort())
    assert.deepEqual(fs.readdirSync(tmp('成员')).sort(), ['🌊.txt','auxiliary.txt'].sort())
    for (const name of 通过) assert.equal(fs.readFileSync(path.resolve(root,name),'utf8'),'格式🌊')
    assert.equal(fs.readFileSync(tmp('新建.txt'),'utf8'), '三')
    assert.deepEqual(fs.readFileSync(tmp('字节.bin')), Buffer.from([0,255,0]))
    assert.deepEqual(fs.readFileSync(tmp('流.bin')), Buffer.from([255,0,1]))
    if (symlink) assert(fs.lstatSync(tmp('链接.txt')).isSymbolicLink())
    console.log('普通文件验收通过，正常路径', 通过.length, '条，拒绝路径', 拒绝.length, '条，逐项核对', forbidden.length, '种文件操作')
    if (!symlink) console.log('当前账户不能创建文件符号链接，已验证目录联接点')
} finally {
    fs.rmSync(root, {recursive:true,force:true,maxRetries:3})
}
