#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const {analyze} = require('./ir/逃逸检查.cjs')

const usage = '用法 node 工具/逃逸分析.cjs IR.json [--function 函数号] [--json]\n' +
    '读取 qimo 中间码 文件.qm --json 导出的 qimo/ir/2。输入文件名为 - 时读取标准输入。'
const kinds = {list:'列表',dictionary:'字典',record:'结构',closure:'闭包',option:'可选',result:'回执',container:'清空后的容器'}
const reasons = {
    return:'随普通结果返回',writeback:'随可变参数写回',direct_call:'传入普通函数',
    indirect_call:'进入函数值调用',callback:'交给回调或任务',builtin_effect:'内置效果未建模',
    external_store:'写入外部或来源未知的容器',unknown_store:'无法确定写入目标',
    unknown_slots:'槽位效果未知，整函数保守处理',unknown_builtin:'未知内置编号，整函数保守处理',
    analysis_limit:'分析超出预算，整函数保守处理'
}
const actions = {alias:'别名',update:'更新',iterate:'遍历',permutation:'换参',default:'缺省值',
    store:'写入',member:'装入',capture:'捕获',load:'取出'}
const clean = s=>s.replace(/[\p{Cc}\p{Cf}]/gu,'�')
function location(x) {
    const call = x.builtin !== undefined ? ' 内置 '+x.builtin :
        x.target >= 100 ? ' 调函数 '+x.target : x.target !== undefined ? ' 运行库 '+x.target : ''
    return '块 '+x.block+' 指令 '+x.instruction+call
}
function explain(x) {
    if (x.action === 'phi') return '块 '+x.predecessor+'→'+x.block+' 合流 '+x.value
    return '指令 '+x.instruction+' '+actions[x.action]+(x.container?' '+x.container:'')
}
function human(report) {
    const s = report.summary
    const lines = ['契墨逃逸分析 · '+(report.test?'测试':'主程序')+' · '+s.functions+' 个函数',
        s.sites+' 个分配站点，局部 '+s.local+'，可能逃逸 '+s.mayEscape+'，整函数保守处理 '+s.degradedFunctions,
        '静态结论仅覆盖已建模站点。可能逃逸含未知效果，局部不保证栈上分配。']
    for (const fn of report.functions) {
        lines.push('', '函数 '+fn.id+' '+clean(fn.name))
        for (const site of fn.sites) {
            const head = '  '+location(site)+' · '+(site.value || '未知槽位')+' '+kinds[site.kind]+' · '
            if (site.local) {
                const {values,uses,example} = site.local
                lines.push(head+'局部，'+values+' 个关联值，'+uses+' 处使用'+
                    (example?'，例如 '+location(example)+' 使用 '+example.value:''))
            } else {
                const {reason,sink,via,truncated} = site.escape
                lines.push(head+'可能逃逸，'+reasons[reason]+(sink?'（'+location(sink)+'）':''))
                if (via?.length) lines.push('    '+via.map(explain).join(' → ')+(truncated?' → …':''))
            }
        }
    }
    return lines.join('\n')
}

function input(file) {
    const fd = file === '-' ? 0 : fs.openSync(file,'r')
    const chunks = []
    let total = 0
    try {
        for (;;) {
            const buf = Buffer.allocUnsafe(65536)
            const size = fs.readSync(fd,buf,0,buf.length,null)
            if (!size) break
            total += size
            if (total > 128*1024*1024) throw Error('中间码超过 128 MiB')
            chunks.push(buf.subarray(0,size))
        }
    } finally {
        if (file !== '-') fs.closeSync(fd)
    }
    const bytes = Buffer.concat(chunks,total)
    // 兼容旧版 Windows PowerShell 的带 BOM UTF-16LE 文件。
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : 'utf-8'
    try { return JSON.parse(new TextDecoder(encoding,{fatal:true}).decode(bytes)) }
    catch { throw Error('无法读取中间码，请提供有效的 UTF-8 或带 BOM 的 UTF-16LE JSON') }
}

const args = process.argv.slice(2)
const json = args.includes('--json')
try {
    if (args.length === 1 && args[0] === '--help') console.log(usage)
    else {
        const [file, ...flags] = args
        if (!file || file.startsWith('--') || flags.filter(x=>x === '--json').length > 1) throw Error(usage)
        const options = flags.filter(x=>x !== '--json')
        if (options.length && (options.length !== 2 || options[0] !== '--function' ||
            !/^[1-9][0-9]{0,7}$/.test(options[1]))) throw Error(usage)
        const report = analyze(input(file),{functionId:options.length ? Number(options[1]) : undefined})
        console.log(json ? JSON.stringify(report) : human(report))
    }
} catch (e) {
    console.error(json ? JSON.stringify({schema:'qimo/escape/1',error:e.message}) : e.message)
    process.exitCode = 1
}
