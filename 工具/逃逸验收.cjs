'use strict'
// 从指定的生产工具导出中间码。验收过程不执行样例或目录中的契墨程序。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cp = require('node:child_process')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {analyze} = require('./ir/逃逸检查.cjs')
const {analyze:valueFlow} = require('./ir/值流检查.cjs')
const {verify} = require('./ir/编译检查.cjs')
const [tool,catalog,reportFile,...more] = process.argv.slice(2)
assert(tool && !more.length && (!reportFile || catalog),
    '用法 node 工具/逃逸验收.cjs 工具 [catalog.json [报告.json]]')
const root = path.resolve(__dirname,'..')
const compiler = path.resolve(tool)
const hash = createHash('sha256')
const spawn = {cwd:root,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:128<<20}

function compile(source,tests=false) {
    const args = ['中间码',source,...(tests ? ['--测试'] : []),'--json']
    const r = cp.spawnSync(compiler,args,spawn)
    if (r.error) throw r.error
    assert.equal(r.status,0,args.join(' ')+'\n'+r.stderr.slice(0,1024))
    const ir = JSON.parse(r.stdout)
    assert.equal(ir.test,tests)
    return ir
}
function inspect(ir,key) {
    const r = analyze(ir)
    assert.equal(r.schema,'qimo/escape/1')
    assert.equal(r.test,ir.test)
    assert.equal(r.summary.functions,ir.functions.length)
    assert.match(r.valueFlowSHA256,/^[0-9a-f]{64}$/)
    const raw = new Map(ir.functions.map(f=>[f.id,f]))
    let local = 0, mayEscape = 0
    for (const f of r.functions) {
        const fn = raw.get(f.id)
        assert.equal(f.name,fn.name)
        const code = fn.blocks.flatMap(b=>b.instructions)
        const seen = new Set()
        function location(x) {
            const block = fn.blocks[x.block]
            assert(block?.reachable)
            if (x.action === 'phi') assert(block.predecessors.includes(x.predecessor))
            else {
                assert(x.instruction >= block.instructions[0].id && x.instruction <= block.instructions.at(-1).id)
                if (x.target !== undefined) assert.equal(code[x.instruction-1].op,'call')
            }
        }
        for (const site of f.sites) {
            assert(!seen.has(site.instruction))
            seen.add(site.instruction)
            location(site)
            if (site.status === 'local') {
                local++
                assert(!site.escape && site.local.values >= 1 && site.local.uses >= 0)
                if (site.local.example) location(site.local.example)
            } else {
                mayEscape++
                assert.equal(site.status,'may_escape')
                assert(!site.local && site.escape.reason)
                if (site.escape.reason !== 'analysis_limit') location(site.escape.sink)
                for (const x of site.escape.via || []) location(x)
            }
        }
    }
    assert.equal(local,r.summary.local)
    assert.equal(mayEscape,r.summary.mayEscape)
    assert.equal(local+mayEscape,r.summary.sites)
    hash.update(JSON.stringify([key,r])+'\n')
    return r
}

const sample = '工具/ir/逃逸样例.qm'
const ir = compile(sample)
const main = inspect(ir,'main')
assert.deepEqual(analyze(ir),main)
assert.equal(main.valueFlowSHA256,valueFlow(ir).sha256)
assert.equal(main.summary.degradedFunctions,0)
const tests = inspect(compile(sample,true),'tests')
function named(report,name) {
    const fn = report.functions.find(f=>f.name === name)
    assert(fn,'缺少函数 '+name)
    return fn
}
function expect(name,...expected) {
    const sites = named(main,name).sites
    assert.deepEqual(sites.map(s=>s.kind+'/'+(s.escape?.reason || 'local')),expected,name)
    return sites
}
const local = 'list/local', result = 'list/return'
expect('读长度',local)
expect('读字段',local,'record/local')
expect('取内层',result,'record/local')
expect('返回嵌套',result,'record/return')
assert(expect('分支别名',result,result).every(s=>s.escape.via.some(x=>x.action === 'phi')))
const back = expect('回边别名',result,result,result)
assert(back[2].escape.via.filter(x=>x.action === 'phi').length >= 2)
expect('只读回边',local,local)
expect('取循环项',result,local,result)
expect('单步读取',result,local,result)
expect('字典读取','dictionary/local',local,local,local)
expect('字典选取','dictionary/local',result,'option/local',result)
assert(expect('改写路径',result,'record/local',local,result)[3].escape.via.some(x=>x.target === 74))
expect('移出内容',local,result,'option/return')
expect('复制子项',local,result,local,result)
assert(expect('闭包返回',result,'closure/return')[0].escape.via.some(x=>x.action === 'capture'))
expect('闭包续绑',result,'closure/local',result,'closure/return')
expect('间接调用','list/indirect_call','closure/indirect_call')
const callee = named(ir,'数项').id
assert.equal(expect('直调边界','list/direct_call')[0].escape.sink.target,callee)
const mutable = expect('替换','list/writeback',result)
assert.deepEqual(mutable.map(s=>s.escape.sink.index),[1,0])
expect('存入外部','list/external_store')
expect('重置',local,'container/return')
expect('固定下标',result,local,local)
expect('动态下标',result,result,local)
expect('位移读取',result,local,result)
expect('展开一层',result,local,local,result)
expect('返回回执',result,'result/return')
expect('读出可选',result,'option/local',result)
expect('临时帧',local)
expect('拼两项',result)
const reorder = expect('交换实参','list/direct_call','list/direct_call')
assert(reorder.every(s=>s.escape.via.filter(x=>x.action === 'permutation').length === 1))
expect('其他内置','list/builtin_effect','list/builtin_effect')
assert.deepEqual(named(tests,'取内层').sites.map(s=>s.status),['may_escape','local'])
assert.equal(analyze(ir,{functionId:callee}).summary.sites,0)
assert.throws(()=>analyze(ir,{functionId:9999999}),/不存在的函数/)

// 结构合法且仍通过值流检查的变体。未知内置与无法确认的修改槽必须整函数保守处理。
function replaceBuiltin(n) {
    const doc = structuredClone(ir)
    const code = named(doc,'其他内置').blocks.flatMap(b=>b.instructions)
    const call = code.find(x=>x.op === 'call' && x.value === '9000025')
    code[call.inputs[1]-1].value = String(n)
    call.value = String(9000000+n)
    valueFlow(doc)
    return doc
}
const unknown = inspect(replaceBuiltin(999),'unknown')
assert(named(unknown,'其他内置').sites.every(s=>s.escape?.reason === 'unknown_builtin'))
assert.equal(unknown.summary.degradedFunctions,1)
assert.throws(()=>analyze(replaceBuiltin(17)),/参数数量不符/)
function unknownSlot(name,builtin) {
    const opaque = structuredClone(ir)
    const f = named(opaque,name)
    const graph = valueFlow(ir,{functionId:f.id}).function
    const first = graph.trace.find(x=>x.builtin === builtin).take[0]
    const def = graph.definitions.find(d=>d.id === first)
    const literal = f.blocks.flatMap(b=>b.instructions)[def.instruction-1]
    assert.equal(literal.value,'6')
    literal.value = '50' // 同一机器参数形状，值流不再给出已知托管整数槽号
    assert.equal(valueFlow(opaque).stats.opaqueSlotEffects,1)
    return opaque
}
const fallback = inspect(unknownSlot('移出内容',285),'unknown_slot')
assert.equal(fallback.summary.degradedFunctions,1)
assert(named(fallback,'移出内容').sites.every(s=>s.escape?.reason === 'unknown_slots'))
assert.deepEqual(named(fallback,'读字段'),named(main,'读字段'))
const reset = named(inspect(unknownSlot('重置',289),'unknown_reset'),'重置')
assert(reset.sites.every(s=>s.escape?.reason === 'unknown_slots'))
assert.equal(reset.sites[1].value,null)

// 即使只查别的函数，也要拒绝结构或托管栈损坏的图。
const broken = structuredClone(ir)
const load = named(broken,'读长度').blocks.flatMap(b=>b.instructions).find(x=>x.op === 'call' && x.value === '3')
load.value = '4'
verify(broken)
assert.throws(()=>analyze(broken,{functionId:callee}),/值栈下溢/)
assert.throws(()=>analyze({schema:'qimo/ir/1'}),/版本/)

function fixture(){
    const repeat = x=>Array(510).fill(x).join('，')
    const chain = Array.from({length:20},(_,i)=>'    令 别名'+(i+1)+' = 别名'+i).join('\n')
    return '函数 密集（位：整数） → 整数 {\n    令 各 = ['+repeat('[1]')+']\n    返回 长度（['+
        repeat('各[位]')+']）\n}\n函数 长链（） → 列表[整数] {\n    令 别名0 = [1]\n'+chain+
        '\n    返回 别名20\n}\n输出（密集（0），长链（））\n'
}

function cli(args,input,status=0) {
    const r = cp.spawnSync(process.execPath,['工具/逃逸分析.cjs',...args],{...spawn,input})
    if (r.error) throw r.error
    assert.equal(r.status,status,r.stderr.slice(0,1024))
    if (status) assert.equal(r.stdout,'')
    else assert.equal(r.stderr,'')
    return status ? r.stderr : r.stdout
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-escape-'))
const file = path.join(tmp,'入口 中间码.json'), fixtureFile = path.join(tmp,'预算.qm')
try {
    fs.writeFileSync(file,'\ufeff'+JSON.stringify(ir),'utf16le')
    const selected = named(main,'替换')
    const filtered = JSON.parse(cli([file,'--function',String(selected.id),'--json']))
    assert.deepEqual(filtered.functions,[selected])
    assert.equal(filtered.summary.functions,1)
    assert.equal(filtered.valueFlowSHA256,main.valueFlowSHA256)
    assert.match(cli([file]),/函数 \d+ 替换[\s\S]*可能逃逸，随可变参数写回/)
    assert.deepEqual(JSON.parse(cli(['-','--json'],JSON.stringify(ir))),main)
    assert.match(JSON.parse(cli(['-','--json'],Buffer.from([0xff]),1)).error,/无法读取中间码/)
    assert.match(JSON.parse(cli(['-','--json'],JSON.stringify(broken),1)).error,/值栈下溢/)
    assert.match(cli([file,'--function','0'],undefined,1),/用法/)
    // 固定索引能分开不同元素，510 个动态索引与 510 个元素形成稠密关系，触发保守降级。
    fs.writeFileSync(fixtureFile,fixture())
    const large = inspect(compile(fixtureFile),'dense')
    assert.equal(large.summary.degradedFunctions,1)
    const dense = named(large,'密集')
    assert.equal(dense.sites.length,512)
    assert(dense.sites.every(s=>s.escape?.reason === 'analysis_limit'))
    const {escape} = named(large,'长链').sites[0]
    assert(escape.truncated && escape.via.length === 12 && escape.reason === 'return' && escape.sink)
} finally {
    for (const p of [file,fixtureFile]) if (fs.existsSync(p)) fs.unlinkSync(p)
    fs.rmdirSync(tmp)
}

const totals = {entries:0,functions:0,sites:0,local:0,mayEscape:0,degradedFunctions:0}
if (catalog) {
    const rows = JSON.parse(fs.readFileSync(catalog,'utf8').replace(/^\uFEFF/,'')).rows
    assert(Array.isArray(rows) && rows.length > 0)
    const seen = new Set()
    for (const {source,entry} of rows) {
        assert(typeof source === 'string' && source && (entry === 'main' || entry === 'tests'))
        // 摘要使用工程相对路径。自建压力样例另用固定键，忽略每次不同的临时目录。
        const key = JSON.stringify([path.relative(root,path.resolve(root,source)).split(path.sep).join('/'),entry])
        assert(!seen.has(key),'目录入口重复 '+key)
        seen.add(key)
        try {
            const {summary} = inspect(compile(source,entry === 'tests'),key)
            totals.entries++
            for (const k of Object.keys(summary)) totals[k] += summary[k]
        } catch (e) { throw Error(source+' '+entry+' '+e.message,{cause:e}) }
    }
}
const report = JSON.stringify({schema:'qimo/escape-check/1',sample:main.summary,tests:tests.summary,
    catalog:totals,sha256:hash.digest('hex')})+'\n'
if (reportFile) fs.writeFileSync(reportFile,report,{encoding:'utf8',flag:'wx'})
process.stdout.write(report)
