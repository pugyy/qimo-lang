// 直接解释维护中的契墨程序，逐字核对生产构建。只接收工具路径和固定测试数量。
// 参照实现不接触生产词流或中间码。本文件只编译本仓固定样本及下方生成的程序。
'use strict'
const {run} = require('./参照/index.cjs')
const {parseArgs} = require('node:util')
const {spawnSync} = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const {WASI} = require('node:wasi')
const {createHash} = require('node:crypto')
const opt = {type:'string'}
const {values} = parseArgs({options:{tool:opt,portable:{type:'boolean'},count:opt,report:opt}})
assert.ok(values.tool,'用法 node --no-warnings 工具/参照验收.cjs --tool 工具 [--portable] [--count 4096或100000] [--report 新文件.json]')
const count=Number(values.count??4096)
assert.ok([4096,100000].includes(count),'--count 只接受 4096 或 100000')
const tool=path.resolve(values.tool)
const root=path.resolve(__dirname,'..')
const host=process.platform+'-'+process.arch
const target={'win32-x64':'windows-x64','linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-arm64':'macos-arm64'}[host]
assert.ok(target && (values.portable || host==='win32-x64'),'请在受支持的系统上使用对应工具')
const windows=target==='windows-x64'
const targets=values.portable?[windows?'WASI':target]:['windows-x64','WASI']
if (values.report) assert.ok(!fs.existsSync(values.report),'报告已存在')
const seed=20261228
const hash=()=>createHash('sha256')
const source=hash(), result=hash()
const stats={entries:0,tests:0,checks:0,generated:0,success:0,direct:0,propagated:0,aborts:{}}

// 调换具名参数、普通实参调用顺序、可变实参出现位置和失败还原，组成八个不同的程序。
// 记次在普通实参求值时改变记录。交付读到的入口值必须已经包含两次更新。
function shipment(index) {
    const rollback=!!(index&1), swapped=!!(index&2), late=!!(index&4)
    const valueArgs=['补：记次（可变 记录，1，补入）','领：记次（可变 记录，2，领用）']
    if(swapped) valueArgs.reverse()
    const names=['轨：可变 记录','账：可变 仓']
    const args=late?[...valueArgs,...names]:[names[0],valueArgs[0],names[1],valueArgs[1]]
    const before=swapped?21:12
    const after=before*10+3
    const failure=rollback?'账 == 原值（账） 且 轨 == 原值（轨）':'长度（账） == 长度（原值（账）） + 1 且 轨 == '+after
    return `权限（终端）
结构 货位（可用：整数，附记：列表[整数]）
操作 记次（可变 次序：整数，位：整数，值：整数） → 整数 {
    次序 = 次序 * 10 + 位
    返回 值
}
函数 核准（数：整数） → 回执[整数] {
    若 数 < 0 { 返回 失败（“不足”） }
    返回 成功（数）
}
操作 交付（可变 账：列表[货位]，领：整数，补：整数，可变 轨：整数，禁：布尔） → 回执[整数]
${rollback?'    失败还原\n':''}    要求 轨 == ${before}
    保证 结果 == 原值（账[0].可用） + 补 - 领 且 轨 == ${after}
    保证 结果 >= 0 或 原值（账[99].可用） == 0
    保证 失败时 失败原因 != “” 且 ${failure}
{
    轨 = 轨 * 10 + 3
    账[0].可用 = 账[0].可用 + 补 - 领
    账[0].附记[0] = 领
    追加（账，货位（补，[领]））
    接 余 = 核准（账[0].可用）
    若 禁 { 返回 失败（“暂停”） }
    返回 成功（余）
}
令 可变 种 = ${seed+index}
遍历 行 在 范围（0，整数（参数（）[0]）） {
    种 = 种 * 48271 % 2147483647
    令 存 = 种 % 17
    令 补入 = 整除（种，17） % 17
    令 领用 = 整除（种，289） % 53
    令 可变 记录 = 0
    令 可变 仓 = [货位（存，[行]）]
    令 留底 = 仓
    令 可变 答 = 0
    分辨 交付（${args.join('，')}，禁：种 % 7 == 0） {
        成功（数） → { 答 = 数 }
        失败（错） → {
            答 = -1
            若 错 == “暂停” { 答 = -2 }
        }
    }
    断言 留底[0].可用 == 存 且 留底[0].附记[0] == 行 且 长度（留底） == 1
    输出（行，答，记录，仓[0].可用，仓[0].附记[0]，长度（仓））
}
`
}

// 另用独立的业务公式约束预期输出，避免两个实现同时接受同一错误。
function business(index, rows) {
    let state=seed+index
    const before=index&2?21:12
    const lines=[]
    for(let i=0;i<rows;i++) {
        state=state*48271%2147483647  // 乘积小于 2^53。
        const current=state%17, add=Math.floor(state/17)%17, take=Math.floor(state/289)%53
        const remaining=current+add-take
        const answer=remaining<0?-1:state%7===0?-2:remaining
        const reverted=answer<0 && (index&1)
        lines.push([i,answer,...(reverted?[before,current,i,1]:[before*10+3,remaining,take,2])].join(' '))
        stats[answer===-1?'propagated':answer===-2?'direct':'success']++
    }
    stats.generated+=rows
    return lines.join('\n')+'\n'
}
const units=`单位 米
函数 原数（甲：米） → 米
    要求 甲 <= 9007199254740992米
    保证 结果 * 1米 + 1米 * 1米 > 结果 * 1米
{ 返回 甲 }
输出（原数（9007199254740992米））
`
const pipeline=`函数 反（值：布尔） → 布尔 { 返回 非 值 }
函数 保持（甲：整数） → 整数
    保证 结果 == 甲 或 假 ▷ 反（）
{ 返回 甲 }
输出（保持（2））
`
const missingRollback=`操作 留痕（可变 次：整数） → 回执[整数]
    保证 失败时 次 == 原值（次）
{
    次 = 次 + 1
    返回 失败（“已记”）
}
令 可变 数 = 0
分辨 留痕（可变 数） {
    成功（余） → { 输出（余） }
    失败（错） → { 输出（错） }
}
`
const errors=[
    ['禁止透支',`函数 借（余：整数） → 整数
    要求 余 > 0
{ 返回 余 - 1 }
输出（借（0））
`,'E301'],
    ['后置要求',pipeline,'E301'],
    ['双写管道',pipeline.replace('▷','|>'),'E301'],
    ['失败写回',missingRollback,'E301'],
    ['拒绝舍入','输出（9223372036854775807 / 1）\n','E110'],
    ['复量上限',units.replaceAll('9007199254740992','9223372036854775807'),'E110'],
    ['整数下限','令 低 = -9223372036854775808\n输出（低 - 1）\n','E110'],
]

const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-ref-'))
const file=name=>path.join(folder,name)
const normalized=data=>data.toString('utf8').replaceAll('\r\n','\n')
const sample=src=>normalized(fs.readFileSync(path.join(root,src)))
const subject=hash().update(fs.readFileSync(tool)).digest('hex')
function execute(exe,args) {
    const p=spawnSync(exe,args,{cwd:folder,windowsHide:true,timeout:120000,maxBuffer:16<<20})
    if(p.error) throw p.error
    assert.equal(p.signal,null)
    assert.ok(Number.isInteger(p.status))
    return {status:p.status,out:normalized(p.stdout),err:normalized(p.stderr)}
}
function wasm(dest,args) {
    const out=file('out'), err=file('err')
    const stdout=fs.openSync(out,'w'),stderr=fs.openSync(err,'w')
    let status
    try {
        const env=new WASI({version:'preview1',stdout,stderr,args:['qimo',...args],returnOnExit:true})
        const mod=new WebAssembly.Module(fs.readFileSync(dest))
        status=env.start(new WebAssembly.Instance(mod,{wasi_snapshot_preview1:env.wasiImport}))
    } finally {
        fs.closeSync(stdout)
        fs.closeSync(stderr)
    }
    return {status,out:normalized(fs.readFileSync(out)),err:normalized(fs.readFileSync(err))}
}

function same(got,expected,label) {
    if(got===expected) return
    const a=got.split('\n'),b=expected.split('\n')
    let i=0
    while(i<a.length && i<b.length && a[i]===b[i]) i++
    throw Error(label+' 第 '+(i+1)+' 行，预期 '+String(b[i]).slice(0,140)+'，得到 '+String(a[i]).slice(0,140))
}
function check(name,text,{test=false,args=[],code,output}={}) {
    const mode=test?'test':'main'
    const input=name+'.qm', src=file(input)
    const label=input+' '+mode
    const ref=run(text,{file:input,mode,args})
    const diagnostic=ref.diagnostic
    if(!ref.ok && !code) throw Error(label+' 参照执行失败 '+JSON.stringify(diagnostic))
    assert.equal(ref.ok,!code,label)
    if(code) {
        assert.equal(diagnostic.code,code,label)
        assert.ok(Number.isInteger(diagnostic.line) && diagnostic.line>0,label)
        assert.equal(ref.stdout,'',label)
        stats.aborts[code]=(stats.aborts[code]||0)+1
    }
    if (output!==undefined) same(ref.stdout,output,label+' 业务公式')
    if (name==='批单') assert.equal(ref.stdout.split('\n').length,count+1)
    if (test) {
        assert.ok(ref.tests.length && ref.tests.every(t=>t.ok),label)
        stats.tests+=ref.tests.length
    }
    source.update(JSON.stringify([input,mode,args,text])+'\n')
    result.update(JSON.stringify([input,mode,args,ref.stdout,code||'',diagnostic?.line||0])+'\n')
    stats.entries++
    fs.writeFileSync(src,text)
    for(const platform of targets) {
        const win=platform==='windows-x64', web=platform==='WASI'
        const flags=test?['--测试']:[]
        for (const skip of win && !test?[false,true]:[false]) {
            const dest=file(win?'app.exe':web?'app.wasm':'app')
            const cmd=web?['网编',src,dest]:win?['构建',src,dest]:['原编',src,dest,'--目标',platform]
            const who=label+' '+platform+(skip?' --证明跳过':'')
            const build=execute(tool,cmd.concat(flags,skip?['--证明跳过']:[]))
            assert.equal(build.status,0,who+' 编译失败 '+(build.err+build.out).slice(0,560))
            assert.equal(build.err,'',who)
            const p=web?wasm(dest,args):execute(dest,args)
            fs.unlinkSync(dest)
            if (code) {
                assert.ok(p.status>0,who+' 应中止')
                const text=p.err+p.out
                assert.deepEqual(Array.from(text.matchAll(/\[(E\d{3})\]/g),m=>m[1]),[code],who+' '+text.slice(0,400))
                assert.ok(text.includes(input+':'+diagnostic.line+':'),who+' 诊断行 '+diagnostic.line+' '+text.slice(0,400))
            } else {
                assert.equal(p.status,0,who+' '+(p.err+p.out).slice(0,450))
                assert.equal(p.err,'',who)
                // 独立测试程序逐项输出，CLI 和参照工具另加一行完成提示。
                same(p.out+(test?'测试完成\n':''),ref.stdout,who)
            }
            stats.checks++
        }
    }
}

try {
    for (const [name,filename] of [['借书','docs/借书.qm'],['整单出借','示例/整单出借.qm']]) {
        const text=sample(filename)
        check(name,text)
        check(name,text,{test:true})
    }
    check('批单',sample('工具/一致性/批单.qm'),{args:[String(count)]})
    check('复量进位',units,{output:'9007199254740992米\n'})
    check('失败还原',missingRollback.replace('    保证','    失败还原\n    保证'),{output:'已记\n'})
    for(const [name,text,code] of errors) check(name,text,{code})
    for(let i=0;i<8;i++) {
        const rows=count/8
        check('交付'+i,shipment(i),{args:[String(rows)],output:business(i,rows)})
    }
    assert.equal(stats.entries,22)
    assert.equal(stats.tests,3)
    assert.equal(stats.generated,count)
    assert.equal(stats.success+stats.direct+stats.propagated,count)
    assert.ok(stats.success && stats.direct && stats.propagated)
    assert.deepEqual(stats.aborts,{E301:4,E110:3})
    assert.equal(stats.checks,values.portable?22:64)
    const report={schema:'qimo/reference/1',tool:subject,targets,seed,count,...stats,
        sourceSHA256:source.digest('hex'),resultSHA256:result.digest('hex')}
    if(values.report) fs.writeFileSync(values.report,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    console.log('通过  源码参照',stats.entries,'个入口，',stats.checks,'次生产构建，批单和八种具名实参程序各',count,'笔',report.resultSHA256)
} finally {
    fs.rmSync(folder,{recursive:true,force:true,maxRetries:4})
}
