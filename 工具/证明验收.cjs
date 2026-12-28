// 逐条核对证明结果，再执行同一源码的普通版、跳过已证保证版、测试版。
// 第一个参数是 Windows 开发器。可追加随行工具，复核相同源码的体检结果。
// 只核对体检时用 node 工具/证明验收.cjs <工具> --check-only [--report 新文件.json]。
'use strict'
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {createHash} = require('node:crypto')
const digest = data=>createHash('sha256').update(data).digest('hex')
const tools = []
let checkOnly = false, output
for (let i=2;i<process.argv.length;i++) {
    const arg = process.argv[i]
    if (arg === '--check-only') {
        assert.ok(!checkOnly,'重复的 --check-only')
        checkOnly = true
    } else if (arg === '--report') {
        assert.ok(!output && process.argv[i+1] && !process.argv[i+1].startsWith('--'),'需要新报告文件')
        output = path.resolve(process.argv[++i])
    } else {
        assert.ok(!arg.startsWith('--'),'未知选项 '+arg)
        tools.push(path.resolve(arg))
    }
}
if (!tools.length) tools.push(path.resolve('qimo.exe'))
const native = tools[0]
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-proof 证明 𠮷-'))
const file = name => path.join(root, name)
const rows = [
    ['转借', '库存：整数，借阅：整数', '借阅 > 0 且 借阅 <= 库存', '结果 + 借阅 == 库存 且 结果 >= 0 且 结果 <= 库存', '令 剩余 = 库存 - 借阅\n    返回 剩余', true],
    ['较大', '甲：整数，乙：整数', '', '结果 >= 甲 且 结果 >= 乙', '若 甲 < 乙 { 返回 乙 }\n    返回 甲', true],
    ['跨界', '甲：整数，乙：整数，丙：整数', '甲 < 乙 且 乙 <= 丙', '结果 < 丙', '返回 甲', true],
    ['同量', '甲：整数，乙：整数', '甲 == 乙', '结果 == 0', '返回 甲 - 乙', true],
    ['两倍', '甲：整数', '甲 >= -100 且 甲 <= 100', '结果 == 甲 + 甲', '返回 甲 * 2', true],
    ['自减', '甲：整数', '', '结果 == 0', '返回 甲 - 甲', true],
    ['差常', '甲：整数，乙：整数', '甲 >= -100 且 甲 <= 100 且 乙 >= -100 且 乙 <= 100 且 甲 + 2 <= 乙', '结果 >= 2', '返回 乙 - 甲', true],
    ['极小', '甲：整数', '甲 == -9223372036854775808', '结果 == -9223372036854775808', '返回 甲', true],
    ['错支', '甲：整数，乙：整数', '', '结果 >= 甲 且 结果 >= 乙', '若 甲 < 乙 { 返回 乙 }\n    返回 乙', false],
    ['缺界', '甲：整数，乙：整数', '甲 >= 乙', '结果 + 乙 == 甲', '返回 甲 - 乙', false],
    ['中间加', '甲：整数', '', '(结果 + 1) - 1 == 甲', '返回 甲', false],
    ['中间减', '甲：整数', '', '(结果 - 1) + 1 == 甲', '返回 甲', false],
    ['中间乘', '甲：整数', '', '结果 * 2 - 结果 == 甲', '返回 甲', false],
    ['中间负', '甲：整数', '', '-(-结果) == 甲', '返回 甲', false],
    ['前提或', '甲：整数', '甲 > 0 或 甲 < 0', '结果 >= 0', '返回 甲', false],
    ['假保证', '甲：整数', '', '结果 != 甲', '返回 甲', false],
    ['可变值', '甲：整数', '', '结果 == 甲', '令 可变 值 = 甲\n    返回 值', false],
    ['错差', '甲：整数，乙：整数', '甲 < 乙', '结果 > 乙', '返回 甲', false],
    ['乘边界', '甲：整数', '甲 == -9223372036854775808', '结果 > 0', '返回 甲 * -1', false],
    ['调用', '甲：整数', '', '结果 == 0', '返回 自减（甲）', false],
    ['过大倍数', '甲：整数', '甲 >= -1 且 甲 <= 1', '结果 == 甲 * 9223372036854775807', '返回 甲 * 9223372036854775807', true],
    ['限反向', '甲：整数，乙：整数', '甲 > 乙', '结果 != 乙', '返回 甲', true],
    ['反例归零', '甲：整数', '', '(结果 + 1) * 0 == 0', '返回 甲', false],
    ['日期辨识', '甲：整数', '', '结果 == 2024', '返回 2024年1月1日', false],
    ['前提乘', '甲：整数', '甲 >= -1 且 甲 <= 1', '结果 == 0', '令 乘数 = 甲 * 9223372036854775807\n    返回 乘数 - 乘数', true],
    ['明示整数', '甲：整数', '', '结果 == 甲', '令 余量：整数 = 甲\n    返回 余量', true],
    ['明示单位', '库存：册，借阅：册', '借阅 > 0册 且 借阅 <= 库存', '结果 + 借阅 == 库存', '令 余量：册 = 库存 - 借阅\n    返回 余量', true, '册'],
    ['外层括号', '甲：整数', '（（甲 >= 0 且 甲 < 100））', '（结果 == 甲 + 1）', '返回 甲 + 1', true],
    ['分支括号', '甲：整数', '', '结果 >= 0', '若 （甲 < 0） { 返回 0 }\n    返回 甲', true],
    ['显式可变', '甲：整数', '', '结果 == 甲', '令 可变 值：整数 = 甲\n    返回 值', false],
    ['内层重名', '甲：整数', '', '结果 == 甲', '若 甲 == 0 { 令 甲：整数 = 1；返回 甲 }\n    返回 甲', false],
    ['局部遮蔽', '甲：整数', '', '结果 == 甲', '令 余：整数 = 甲\n    若 甲 == 0 { 令 余：整数 = 1；返回 余 }\n    返回 余', false],
    ['析取括号', '甲：整数', '（甲 > 0 或 甲 < 0）', '结果 >= 0', '返回 甲', false],
    ['注解溢出', '甲：整数', '', '结果 == 甲', '令 后：整数 = 甲 + 1\n    返回 后 - 1', false],
    ['括号溢出', '甲：整数', '', '（（结果 + 1） - 1 == 甲）', '返回 甲', false],
    ['管道保证', '甲：整数', '', '结果 == 甲 或 假 ▷ 反（）', '返回 甲', false],
    ['管道前提', '甲：整数', '甲 > 0 且 真 |> 反（）', '结果 > 0', '返回 甲', false],
    ['管道分支', '甲：整数', '', '结果 > 0', '若 甲 > 0 且 真 ▷ 反（） { 返回 甲 }\n    返回 1', false],
    ['管道后继', '甲：整数', '', '结果 > 0', '若 甲 <= 0 或 假 |> 反（） { 返回 1 }\n    返回 甲', false],
    ['管道括号', '甲：整数', '', '（结果 == 甲 或 假 ▷ 反（））', '返回 甲', false],
    ['未达管道', '甲：整数', '', '结果 == 甲 或 （假 ▷ 反（））', '返回 甲', true],
    ['管道链', '甲：整数', '', '结果 == 甲 或 假 ▷ 反（） |> 反（） ▷ 反（）', '返回 甲', false],
    ['管道上界', '甲：整数', '甲 < 9223372036854775807 且 甲 >= 0 ▷ 接受（）', '结果 + 1 > 结果', '返回 甲', false],
    ['共用上限', '甲：册，乙：册', '（甲 >= 0册 且 乙 >= 0册） 且 甲 <= 100册 - 乙', '结果 <= 100册 且 （结果 >= 甲 且 结果 >= 乙）', '返回 甲 + 乙', true,'册'],
    ['限额反序', '甲：整数，乙：整数', '甲 >= 0 且 乙 >= 0 且 甲 < 100 - 乙', '结果 < 100', '返回 乙 + 甲', true],
    ['反向合计', '甲：整数，乙：整数', '甲 <= 0 且 乙 <= 0 且 甲 >= -100 - 乙', '结果 >= -100', '返回 乙 + 甲', true],
    ['传递合计', '甲：整数，乙：整数，丙：整数', '甲 >= 0 且 乙 >= 0 且 甲 <= 丙 且 丙 <= 100 - 乙', '结果 <= 100', '返回 甲 + 乙', true],
    ['和转差', '甲：整数，乙：整数，丙：整数', '甲 >= 0 且 甲 <= 100 且 乙 >= 0 且 乙 <= 100 且 丙 >= 0 且 丙 <= 100 且 甲 + 乙 < 80 且 丙 + 乙 >= 80', '结果 < 丙', '返回 甲', true],
    ['守住上沿', '甲：整数', '', '结果 == 9223372036854775807 或 结果 + 1 > 结果', '返回 甲', true],
    ['守住下沿', '甲：整数', '', '结果 == -9223372036854775808 或 -(-结果) == 甲', '返回 甲', true],
    ['否定析取', '甲：整数', '非（甲 < 0 或 甲 > 99）', '非（结果 < 1 或 结果 > 100）', '返回 甲 + 1', true],
    ['析取分支', '甲：整数', '', '结果 >= 0 且 结果 <= 10', '若 甲 < 0 或 甲 > 10 { 返回 0 }\n    返回 甲', true],
    ['短路代数', '甲：整数，乙：整数', '', '（结果 < 乙 且 乙 > 结果） 或 结果 > 乙', '返回 甲', false],
    ['短路优先', '甲：整数', '', '结果 < 0 或 结果 >= 0 且 结果 == 甲', '返回 甲', true],
    ['短路危险', '甲：整数', '', '结果 + 1 > 结果 或 结果 == 9223372036854775807', '返回 甲', false],
    ['短路丢错', '甲：整数', '', '（结果 + 1 > 结果 且 假） 或 真', '返回 甲', false],
    ['下界未守', '甲：整数', '', '结果 != -9223372036854775808 或 -结果 >= 0', '返回 甲', false],
    ['越过限额', '甲：整数，乙：整数', '甲 >= 0 且 乙 >= 0 且 甲 <= 100 - 乙', '结果 < 100', '返回 甲 + 乙', false],
    ['两数异号', '甲：整数，乙：整数', '甲 >= 0 且 乙 >= 0 且 甲 <= 100 - 乙', '结果 >= 0', '返回 甲 - 乙', false],
    ['上限未守', '甲：整数，乙：整数', '乙 >= 0 且 甲 >= 0 且 甲 <= 9223372036854775807 - 乙', '结果 + 1 > 结果', '返回 甲 + 乙', false],
    ['和缺下界', '甲：整数，乙：整数', '乙 <= 0 且 甲 <= -1 - 乙', '结果 < 0', '返回 甲 + 乙', false],
    ['复量相等', '甲：册', '', '结果 * 1册 == 甲 * 1册', '返回 甲', true, '册'],
    ['复量加一', '甲：册', '甲 <= 9007199254740992册', '结果 * 1册 + 1册 * 1册 > 结果 * 1册', '返回 甲', true, '册'],
    ['复量前提', '甲：册', '甲 <= 9007199254740992册 且 甲 * 1册 + 1册 * 1册 <= 9007199254740992册 * 1册', '结果 < 9007199254740992册', '返回 甲', true, '册'],
    ['复量分支', '甲：册', '', '结果 < 9007199254740992册', '若 甲 <= 9007199254740992册 且 甲 * 1册 + 1册 * 1册 <= 9007199254740992册 * 1册 { 返回 甲 }\n    返回 0册', true, '册'],
    ['复量加溢', '甲：册', '', '结果 * 1册 + 1册 * 1册 > 结果 * 1册', '返回 甲', false, '册'],
    ['复量减溢', '甲：册', '', '结果 * 1册 - 1册 * 1册 < 结果 * 1册', '返回 甲', false, '册'],
    ['复量乘溢', '甲：册', '', '结果 * 2册 == 甲 * 2册', '返回 甲', false, '册'],
    ['复量提升', '甲：册', '', '结果 * 1册 == 甲 * 1.0册', '返回 甲', false, '册'],
    ['复合量纲', '甲：整数', '', '结果 == 甲', '令 面积：册*册 = 2册 * 2册\n    返回 甲', false],
]
function define([name, params, pre, post, body, , type = '整数']) {
    const requireLine = pre ? '    要求 ' + pre + '\n' : ''
    return `函数 ${name}（${params}） → ${type}
${requireLine}    保证 ${post}
{
    ${body}
}
`
}
// 即使有同名单位，2024年1月1日 仍然按日期字面量编译。
const program = '单位 年1月1日\n单位 册\n函数 反（值：布尔） → 布尔 { 返回 非 值 }\n函数 接受（值：布尔） → 布尔 { 返回 真 }\n' + rows.map(define).join('\n') + `
令 情况 = 参数（）[0]
若 情况 == “加” { 输出（中间加（9223372036854775807）） }
若 情况 == “减” { 输出（中间减（-9223372036854775808）） }
若 情况 == “乘” { 输出（中间乘（9223372036854775807）） }
若 情况 == “负” { 输出（中间负（-9223372036854775808）） }
若 情况 == “归零” { 输出（反例归零（9223372036854775807）） }
若 情况 == “错” { 输出（假保证（10）） }
若 情况 == “日期” { 输出（日期辨识（1）） }
若 情况 == “错支” { 输出（错支（1，-1）） }
若 情况 == “前提” { 输出（转借（1，2）） }
若 情况 == “缺界” { 输出（缺界（9223372036854775807，-1）） }
若 情况 == “注解” { 输出（注解溢出（9223372036854775807）） }
若 情况 == “括号” { 输出（括号溢出（9223372036854775807）） }
若 情况 == “重名” { 输出（内层重名（0）） }
若 情况 == “遮蔽” { 输出（局部遮蔽（0）） }
若 情况 == “析取” { 输出（析取括号（-1）） }
若 情况 == “管道保证” { 输出（管道保证（0）） }
若 情况 == “管道前提” { 输出（管道前提（0）） }
若 情况 == “管道分支” { 输出（管道分支（0）） }
若 情况 == “管道后继” { 输出（管道后继（0）） }
若 情况 == “管道括号” { 输出（管道括号（0）） }
若 情况 == “管道链” { 输出（管道链（0）） }
若 情况 == “管道上界” { 输出（管道上界（9223372036854775807）） }
若 情况 == “短路危险” { 输出（短路危险（9223372036854775807）） }
若 情况 == “短路丢错” { 输出（短路丢错（9223372036854775807）） }
若 情况 == “下界未守” { 输出（下界未守（-9223372036854775808）） }
若 情况 == “越过限额” { 输出（越过限额（90，10）） }
若 情况 == “两数异号” { 输出（两数异号（0，10）） }
若 情况 == “上限未守” { 输出（上限未守（0，9223372036854775807）） }
若 情况 == “和缺下界” { 输出（和缺下界（-9223372036854775808，-1）） }
若 情况 == “复量前提” { 输出（复量前提（9007199254740992册）） }
若 情况 == “复量加溢” { 输出（复量加溢（9223372036854775807册）） }
若 情况 == “复量减溢” { 输出（复量减溢（-9223372036854775808册）） }
若 情况 == “复量乘溢” { 输出（复量乘溢（9223372036854775807册）） }
若 情况 == “复量提升” { 输出（复量提升（9007199254740993册）） }
若 情况 == “成功” {
    断言 复量相等（9007199254740993册） == 9007199254740993册
    断言 复量加一（9007199254740992册） == 9007199254740992册
    断言 复量前提（9007199254740991册） == 9007199254740991册
    断言 复量分支（9007199254740992册） == 0册
    断言 未达管道（3） == 3
    断言 共用上限（98册，2册） == 100册
    断言 限额反序（0，99） == 99
    断言 反向合计（-62，-38） == -100
    断言 传递合计（30，60，40） == 90
    断言 和转差（19，60，20） == 19
    断言 守住上沿（9223372036854775807） == 9223372036854775807
    断言 守住下沿（-9223372036854775808） == -9223372036854775808
    断言 否定析取（99） == 100
    断言 析取分支（-1） == 0
    断言 短路优先（0） == 0
    输出（转借（9223372036854775807，1））
    输出（较大（-9223372036854775808，9223372036854775807））
    输出（跨界（-9223372036854775808，-1，9223372036854775807））
    输出（过大倍数（-1））
    输出（自减（-9223372036854775808））
    输出（明示单位（10册，3册））
    输出（外层括号（99））
}
测试 “守恒” {
    断言 转借（7，1） == 6
    断言 明示单位（7册，1册） == 6册
    断言 共用上限（99册，1册） == 100册
    断言 守住上沿（9223372036854775807） == 9223372036854775807
}
`

function run(tool, args, expected) {
    const p = spawnSync(tool, args, {windowsHide:true, encoding:'utf8', timeout:90000, maxBuffer:16<<20})
    if (p.error) throw p.error
    const out = (p.stdout + p.stderr).replaceAll('\r\n','\n').trim()
    const log = args.join(' ') + '\n' + out.slice(0,1400)
    assert.equal(p.signal, null, log)
    if (expected) assert.ok(p.status > 0 && out.includes('[' + expected + ']'), log)
    else assert.equal(p.status, 0, log)
    return out
}
function inspect(tool, source) {
    return JSON.parse(run(tool, ['体检',source,'--json']))
}
function diagnostic(tool, args, code) {
    const p = spawnSync(tool, args, {windowsHide:true, encoding:'utf8', timeout:90000})
    if (p.error) throw p.error
    assert.equal(p.status, 1, args.join(' ') + '\n' + p.stdout + p.stderr)
    assert.equal(p.stderr, '')
    const doc = JSON.parse(p.stdout)
    assert.equal(doc.schema, 'qimo/check/1')
    assert.equal(doc.ok, false)
    const d = doc.diagnostics[0]
    assert.equal(d.code, code, args.join(' '))
    assert.ok(Number.isInteger(d.line) && Number.isInteger(d.column) && typeof d.file === 'string' && d.message.length)
}
function commandHelp(tool) {
    const json = (...args) => JSON.parse(run(tool, args))
    const index = json('帮助','--json')
    const source = file('保证.qm')
    for (const args of [
        ['体检','--json'], ['体检','--json',source], ['体检',source,'--json','--json'],
        ['体检',source,'--未知','--json'], ['体检',source,'--json',source],
        ['说明','体检','重复名称','--json'], ['帮助','体检','重复名称','--json']
    ]) diagnostic(tool,args,'E001')
    for (const cmd of ['检查','体检','运行']) {
        const item = index.find(i => i.name === cmd)
        assert.deepEqual(json('说明',cmd,'--json'), item)
        assert.deepEqual(json('说明','--json',cmd), item)
    }
    assert.equal(run(tool,['说明','运行']),run(tool,['帮助','运行']))
    assert.deepEqual(json('说明','包','--json'),index.filter(i => i.category === '包与签名仓库'))
    const glossary = json('说明','目录','--json').items
    for (const name of ['测试','判表','反推','权限','流程']) {
        assert.equal(json('说明',name,'--json'), glossary.find(i => i.name === name).summary)
    }
    if (!index.some(i => i.name === '新建')) diagnostic(tool,['说明','新建','--json'],'E001')
    assert.equal(json('说明','E107','--en','--json').code,'E107')
}

// 独立用 BigInt 穷举小整数区间，不依赖契墨的区间表示或代码生成器。
function finiteCases() {
    const ops = new Map([
        ['<',(a,b)=>a<b], ['<=',(a,b)=>a<=b], ['==',(a,b)=>a===b],
        ['>',(a,b)=>a>b], ['>=',(a,b)=>a>=b], ['!=',(a,b)=>a!==b]
    ])
    // 不在第一个反例处停止。每个条款都记录满足前提的项数和实际不成立的项数。
    const cases = []
    function add(row,domain,holds) {
        const failures = domain.filter(item=>!holds(item)).length
        cases.push([...row,failures===0,'整数',{inputs:domain.length,failures}])
    }
    for (const [op,cmp] of ops) for (const offset of [-1n,0n,1n]) {
        const pre = `甲 >= -4 且 甲 <= 4 且 乙 >= -4 且 乙 <= 4 且 甲 + (${offset}) ${op} 乙`
        const eligible = []
        for (let a = -4n; a <= 4n; ++a) for (let b = -4n; b <= 4n; ++b)
            if (cmp(a+offset,b)) eligible.push({a,b,r:a-b})
        assert.ok(eligible.length)
        const checks = [
            ['结果 >= 0', ({r}) => r>=0n],
            ['结果 <= 0', ({r}) => r<=0n],
            ['结果 != 0', ({r}) => r!==0n],
            ['结果 + 乙 == 甲', ({a,b,r}) => r+b===a],
            ['结果 * 2 + 乙 * 2 == 甲 * 2', ({a,b,r}) => r*2n+b*2n===a*2n],
            ['结果 * 2 + 乙 == 甲', ({a,b,r}) => r*2n+b===a]
        ]
        for (const [post,holds] of checks)
            add(['穷查'+cases.length,'甲：整数，乙：整数',pre,post,'返回 甲 - 乙'],eligible,holds)
    }
    // 正负参数组成的两条约束能否传递，独立枚举 729 种输入，不用证明器的差表。
    const params = '甲：整数，乙：整数，丙：整数'
    const bounds = ['甲','乙','丙'].map(n=>'（'+n+' >= -4 且 '+n+' <= 4）').join(' 且 ')
    for (const left of [1n,-1n]) for (const right of [1n,-1n]) for (const offset of [-2n,0n,2n]) {
        const ls = left === 1n ? '+' : '-', rs = right === 1n ? '+' : '-'
        const pre = bounds+' 且 甲 '+ls+' 乙 <= ('+offset+') 且 丙 '+rs+' 乙 > ('+offset+')'
        const eligible = []
        for (let a=-4n;a<=4n;a++) for (let b=-4n;b<=4n;b++) for (let c=-4n;c<=4n;c++) {
            if (a+left*b<=offset && c+right*b>offset) eligible.push({a,b,c,r:b*left+a})
        }
        assert.ok(eligible.length)
        const checks = [
            ['结果 <= ('+offset+')', ({r})=>r<=offset],
            ['结果 < ('+offset+')', ({r})=>r<offset],
            ['甲 < 丙', ({a,c})=>a<c],
            ['甲 >= 丙', ({a,c})=>a>=c],
            ['结果 < 丙 '+rs+' 乙', ({b,c,r})=>r<c+right*b],
            ['结果 == 甲 '+ls+' 乙 且 （结果 < 丙 或 乙 != 0）', ({a,b,c,r})=>r===a+left*b && (r<c || b!==0n)],
            ['非（甲 >= 丙 或 丙 < 0）', ({a,c})=>!(a>=c || c<0n)],
            ['甲 <= 丙 或 乙 > 0 且 结果 == 甲', ({a,b,c,r})=>a<=c || b>0n && r===a]
        ]
        for (const [post,holds] of checks)
            add(['有向'+cases.length,params,pre,post,'返回 甲 '+ls+' 乙'],eligible,holds)
    }
    // 把完整的 int64 极端邻域交给 BigInt 求值，右侧是否可达也属于被比较的行为。
    const max = (1n<<63n)-1n, min = -max-1n
    for (const lo of [min,min+1n,-1n,max-3n,max-2n]) {
        const hi = lo+2n, domain = [lo,lo+1n,hi]
        const pre = '甲 >= '+lo+' 且 甲 <= '+hi
        for (const delta of [-2n,-1n,1n,2n]) {
            const sign = delta > 0n ? '>' : '<'
            const edge = (delta > 0n ? max : min)-delta
            const guard = '甲 '+sign+' ('+edge+')'
            const check = '结果 + ('+delta+') '+sign+' 甲'
            const safe = n=>n+delta>=min && n+delta<=max
            for (const [post,holds] of [
                [guard+' 或 '+check, n=>(delta>0n?n>edge:n<edge) || safe(n)],
                [check+' 或 '+guard, safe],
                ['（'+check+' 且 假） 或 真',safe],
                ['非（'+guard+'） 且 '+check,n=>(delta>0n?n<=edge:n>=edge) && safe(n)]
            ]) add(['极界'+cases.length,'甲：整数',pre,post,'返回 甲'],domain,holds)
        }
    }
    return cases
}
function verify(tool, generated) {
    commandHelp(tool)
    for (const cmd of ['体检','中间码','目标']) {
        diagnostic(tool,[cmd,file('量纲错.qm'),'--json'],'E107')
        diagnostic(tool,[cmd,file('未创建.qm'),'--json'],'E402')
        diagnostic(tool,[cmd,'--json'],'E001')
        diagnostic(tool,[cmd,file('保证.qm'),'--json','--json'],'E001')
        diagnostic(tool,[cmd,file('保证.qm'),'--错','--json'],'E001')
        run(tool,[cmd,file('量纲错.qm')],'E107')
    }
    diagnostic(tool,['中间码',file('量纲错.qm'),'--测试','--json'],'E107')
    diagnostic(tool,['中间码',file('量纲错.qm'),'--json','--测试'],'E107')
    diagnostic(tool,['中间码',file('保证.qm'),'--测试','--测试','--json'],'E001')
    for (const sample of ['docs/借书.qm','示例/小书房','示例/分支证明.qm']) {
        const report = inspect(tool, sample)
        assert.equal(report.总计, 1, sample)
        assert.equal(report.已证, 1, sample)
        if (sample.includes('借书')) assert.match(report.条款[0].说明,/\[0, 9223372036854775806\]/)
    }
    const report = inspect(tool, file('保证.qm'))
    assert.equal(report.总计, rows.length)
    for (const [i,row] of rows.entries()) {
        const item = report.条款[i]
        assert.equal(item.函数名,row[0])
        assert.equal(item.已证,row[5],JSON.stringify(item))
    }
    assert.equal(report.已证, rows.filter(r => r[5]).length)
    const finite = inspect(tool, file('有限域.qm'))
    assert.equal(finite.总计,generated.length)
    for (const [i,row] of generated.entries()) {
        const item = finite.条款[i]
        assert.equal(item.函数名,row[0])
        if (item.已证) assert.ok(row[5], '不成立的保证被消除 ' + define(row))
        if (row[5]) assert.ok(item.已证, '证明精度下降 ' + define(row))
    }
    assert.equal(finite.已证,finite.条款.filter(x=>x.已证).length)
    // 绝对目录由宿主决定，不参与比较。其余取原文、判定和区间说明。
    return [report,finite].map(r=>r.条款.map(({函数名,条文,已证,说明})=>[函数名,条文,已证,说明]))
}
function builds() {
    const source = file('保证.qm')
    const normal = file('保留.exe'), optimized = file('跳过.exe'), test = file('测试.exe')
    run(native,['构建',source,normal])
    const log = run(native,['构建',source,optimized,'--证明跳过'])
    assert.ok(log.includes('--证明跳过 ' + rows.filter(r => r[5]).length + ' 处'),log)
    run(native,['构建',source,test,'--证明跳过','--测试'])
    // 核对实际成品的契约失败分支，检测仅报告已证却没有消除的回归。
    for (const target of [normal,optimized,test]) {
        const image = fs.readFileSync(target)
        assert.equal(image.includes('转借 未满足保证'),target !== optimized)
        assert.equal(image.includes('明示单位 未满足保证'),target !== optimized)
        assert.equal(image.includes('共用上限 未满足保证'),target !== optimized,target)
        assert.equal(image.includes('守住上沿 未满足保证'),target !== optimized)
        assert.ok(image.includes('转借 未满足要求'))
        if (target !== test) assert.ok(image.includes('假保证 未满足保证'))
    }
    assert.match(run(test,[]),/通过\s+守恒/)
    const expected = ['9223372036854775806','9223372036854775807','-9223372036854775808','-9223372036854775807','0','7册','100'].join('\n')
    for (const target of [normal,optimized]) assert.equal(run(target,['成功']),expected)
    const contractErrors = ['错','错支','前提','日期','重名','遮蔽','析取','管道保证','管道前提','管道分支','管道后继','管道括号','管道链','复量前提','越过限额','两数异号']
    for (const scenario of ['加','减','乘','负','归零','缺界','注解','括号','管道上界','短路危险','短路丢错','下界未守','上限未守','和缺下界','复量加溢','复量减溢','复量乘溢','复量提升',...contractErrors]) {
        const code = contractErrors.includes(scenario) ? 'E301' : 'E110'
        const a = run(normal,[scenario],code)
        const b = run(optimized,[scenario],code)
        assert.equal(b,a)
    }
}
try {
    const generated = finiteCases()
    fs.writeFileSync(file('保证.qm'),program,{flag:'wx'})
    fs.writeFileSync(file('量纲错.qm'),'单位 册\n令 借阅：册 = 1\n',{flag:'wx'})
    fs.writeFileSync(file('有限域.qm'),generated.map(define).join('\n') + '\n输出（0）\n',{flag:'wx'})
    const baseline = verify(native,generated)
    for (const tool of tools.slice(1)) assert.deepEqual(verify(tool,generated),baseline)
    if (!checkOnly) builds()
    const model = generated.map(row=>row[7])
    const evidence = {
        schema:'qimo/proof-check/1',
        cases:rows.length, provenCases:rows.filter(r=>r[5]).length,
        formulas:generated.length, proven:baseline[1].filter(r=>r[2]).length,
        valid:generated.filter(row=>row[5]).length,
        inputs:model.reduce((n,r)=>n+r.inputs,0),
        counterexamples:model.reduce((n,r)=>n+r.failures,0),
        sourceSHA256:digest(program+'\0'+fs.readFileSync(file('有限域.qm'),'utf8')),
        modelSHA256:digest(JSON.stringify(model)),
        resultSHA256:digest(JSON.stringify(baseline))
    }
    if (output) fs.writeFileSync(output,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'})
    console.log('通过  区间与线性关系证明',tools.length,'个宿主，',rows.length,'组正反例，',generated.length,
        '条有限域保证，',evidence.inputs,'条输入与保证的组合，',evidence.counterexamples,'个反例',
        checkOnly?'（静态体检）':'（普通版、优化版与测试版）')
} finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
}
