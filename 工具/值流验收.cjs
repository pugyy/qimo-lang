'use strict'
// 每项都从生产工具重新导出 qimo/ir/2，不运行项目。值流负例须先通过原来的结构门。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cp = require('node:child_process')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {verify} = require('./ir/编译检查.cjs')
const {analyze} = require('./ir/值流检查.cjs')

const [tool,catalog,report,kernel,...more] = process.argv.slice(2)
assert(tool && !more.length && (!kernel || report),
    '用法 node 工具/值流验收.cjs 工具 [catalog.json [值流报告.json [编译器.qm]]]')
const root = path.resolve(__dirname,'..')
const compiler = path.resolve(tool)
const rows = catalog ? JSON.parse(fs.readFileSync(catalog,'utf8').replace(/^\uFEFF/,'')).rows : []
assert(Array.isArray(rows) && (!catalog || rows.length),'目录为空或无效')
const result = {schema:'qimo/value-check/1',entries:0,samples:0,negative:0,stats:{}}
const hash = createHash('sha256')
const seen = new Set()

function compile(source,tests) {
    const args = ['中间码',source,...(tests?['--测试']:[]),'--json']
    const r = cp.spawnSync(compiler,args,{cwd:root,encoding:'utf8',timeout:300000,
        windowsHide:true,maxBuffer:128<<20})
    if (r.error) throw r.error
    assert(r.status === 0 && !r.signal,args.join(' ')+'\n'+r.stderr.slice(0,1024))
    const ir = JSON.parse(r.stdout)
    assert.equal(ir.test,tests)
    return ir
}
function check(source,tests=false,sample=true,key=source) {
    const ir = compile(source,tests)
    const functions = []
    let summary
    try { summary = analyze(ir,{onFunction:sample?f=>functions.push(f):undefined}) }
    catch (e) { throw Error(source+' '+e.message,{cause:e}) }
    for (const [name,count] of Object.entries(summary.stats)) {
        const old = result.stats[name] || 0
        result.stats[name] = name === 'maxHeight'?Math.max(old,count):old+count
    }
    hash.update(JSON.stringify([key,tests,summary.sha256])+'\n')
    result[sample?'samples':'entries']++
    return {ir,functions,summary}
}

function find(list,predicate) {
    const x = list.find(predicate)
    assert(x,'缺少预期的生产定义')
    return x
}
const named = (doc,name) => find(doc.functions,f=>f.name === name)
const flat = (doc,name) => named(doc,name).blocks.flatMap(b=>b.instructions)
const call = (code,t) => find(code,x=>x.op === 'call' && x.value === String(t))
const arg = (code,t,i=0) => code[call(code,t).inputs[i+1]-1]
function reject(sample,edit,reason) {
    const copy = structuredClone(sample.ir)
    edit(copy)
    verify(copy)
    assert.throws(()=>analyze(copy),e=>e.constructor === Error && e.message.includes(reason),
        '应由值流层拒绝，原因须包含 '+reason)
    result.negative++
}

const loops = check('工具/ir/分支与捕获.qm')
const nested = check('工具/ir/函数与临时帧.qm')
const integers = check('工具/ir/整数边界.qm')
const siblings = check('工具/ir/闭包边界.qm')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-flow-'))
const input = path.join(tmp,'值流.qm')
let branches
try {
    fs.writeFileSync(input,`函数 调整（甲：整数，乙：整数） → 整数 { 返回 甲 + 乙 }
函数 转换（可用：布尔，原值：整数） → 整数 { 返回 调整（分辨 可用 { 真 → 原值，假 → -1 }，3） }
函数 递减（量：整数） → 整数 {
    若 量 > 0 { 返回 递减（量 - 1） }
    返回 量
}
操作 交换（可变 甲：整数，可变 乙：整数） → 整数 {
    令 旧 = 甲
    甲 = 乙
    乙 = 旧
    若 甲 == 乙 { 返回 0 }
    返回 旧
}
操作 截止（） { 终止（“到此停止”） }
令 可变 左 = 1
令 可变 右 = 2
输出（转换（真，8），转换（假，8），递减（3），交换（可变 左，可变 右））
输出（调整（乙：5，甲：6） + 1）
令 首 = 函（甲：整数，乙：整数） → 调整（甲，乙）
令 次 = 绑定（首，1）
输出（次（2））
若 左 == 右 { 截止（） }
`)
    branches = check(input,false,true,'值流.qm')
} finally {
    if (fs.existsSync(input)) fs.unlinkSync(input)
    fs.rmdirSync(tmp)
}

// 校验查询数据的双向联系。分辨表达式的两臂各产生一个值，合流后作为直调的首参。
const select = named(branches,'转换')
const phi = find(select.definitions,d=>d.area === 'values')
const direct = find(select.trace,t=>t.target === named(branches,'调整').id)
assert.equal(direct.take[0],phi.id)
assert.equal(direct.take.length,2)
assert.equal(direct.give.length,1)
assert.equal(direct.height,1)
assert.deepEqual(select.returnKinds,['i64'])
assert.equal(find(select.definitions,d=>d.id === direct.give[0]).kind,'i64')
assert.deepEqual(phi.inputs.map(e=>e.block),find(select.blocks,b=>b.id === phi.block).predecessors)
assert.equal(new Set(phi.inputs.map(e=>e.value)).size,2)
assert(phi.uses.some(u=>u.instruction === direct.id && u.role === 'take' && u.index === 0))
for (const edge of phi.inputs) {
    const d = find(select.definitions,x=>x.id === edge.value)
    assert(d.uses.some(u=>u.phi === phi.id && u.predecessor === edge.block))
}
const loop = named(loops,'合计')
const back = find(loop.definitions,d=>d.area === 'locals' && d.kind === 'i64' &&
    d.inputs.some(e=>e.block > d.block))
assert(back.uses.some(u=>u.role === 'read'))
// 单臂类型不确定时不得猜测。初始边改为浮点，回边仍为整数，重算受影响的使用。
const mixed = structuredClone(loops.ir)
const seed = find(back.inputs,e=>e.block < back.block)
const producer = find(loop.definitions,d=>d.id === seed.value)
const initial = flat(mixed,'合计')[producer.instruction-1]
assert.equal(initial.value,'6')
initial.value='50'
const weakened = analyze(mixed,{functionId:loop.id})
assert.equal(find(weakened.function.definitions,d=>d.id === back.id).kind,'?')
assert(weakened.stats.unprovenInputs > loops.summary.stats.unprovenInputs)
assert.equal(named(branches,'递减').returns,1)
assert.equal(named(branches,'交换').returns,3)
assert.equal(named(branches,'截止').returns,null)
assert(branches.summary.stats.nonReturningCalls >= 2)
assert(branches.summary.stats.permutations > 0)
assert(named(branches,'入口').definitions.some(d=>d.orderUnknown && d.kind === '?'))
assert(named(branches,'入口').definitions.some(d=>d.rebind && d.kind === 'closure:1'))
assert(nested.summary.stats.temporaryFrames > 0 && nested.summary.stats.indirectCalls > 0)
assert(siblings.functions.some(f=>f.definitions.some(d=>d.kind === 'closure:5' && d.captures === 1)))
assert(integers.summary.stats.integerOps >= 16)
assert(named(integers,'入口').definitions.some(d=>d.literal === '-9223372036854775808'))
assert.equal(analyze(branches.ir,{functionId:select.id}).sha256,branches.summary.sha256)

// 帧内下溢、读空槽、栈前缀泄漏、分辨合流和循环回边。
reject(branches,d=>call(flat(d,'调整'),3).value='4','值栈下溢')
reject(loops,d=>arg(flat(d,'合计'),3).value='1','读取缺少定义的槽')
reject(loops,d=>arg(flat(d,'入口'),8000021).value='1','入口退出时值栈不为空')
reject(branches,d=>call(flat(d,'转换'),19).value='3','值栈高度冲突')
reject(loops,d=>call(flat(d,'合计'),49).value='3','值栈高度冲突')
// 被调函数声明多取一个实参，调用指令自身及全部机器实参仍合法。
reject(branches,d=>{
    const code = flat(d,'调整')
    arg(code,1,0).value='3'
    arg(code,1,1).value='3'
},'值栈下溢，需要 3')
reject(branches,d=>arg(flat(d,'交换'),72).value='1','不同出口返回宽度冲突')
reject(loops,d=>arg(flat(d,'合计'),65,1).value='2','值栈下溢')
reject(siblings,d=>{
    const c = flat(d,'两侧')
    const use = find(c,x=>x.op === 'call' && x.value === '3' && c[x.inputs[1]-1].value === '2')
    c[use.inputs[1]-1].value='1'
},'需要 closure:1，实际 closure:5')
// 有定义但种类错，包含经局部槽传递的值和条件寄存器。
reject(integers,d=>{
    const code = flat(d,'入口')
    find(code,op=>op.op === 'call' && op.value === '6' &&
        code[op.inputs[1]-1].value === '-9223372036854775808').value='50'
},'需要 i64，实际 f64')
reject(branches,d=>find(flat(d,'递减'),op=>op.op === 'i64.gt.s').op='i64.add.checked','需要 bool，实际 i64')
reject(branches,d=>find(flat(d,'调整'),op=>op.op === 'i64.add.checked').op='i64.eq','需要 i64，实际 bool')
reject(branches,d=>d.constants[Number(arg(flat(d,'入口'),53).value)].bytes=2,'换参表长度无效')

for (const {source,entry} of rows) {
    assert(typeof source === 'string' && source && (entry === 'tests' || entry === 'main'))
    const key = JSON.stringify([source,entry])
    assert(!seen.has(key),'目录入口重复 '+key)
    seen.add(key)
    check(source,entry === 'tests',false)
}
assert.equal(result.entries,rows.length)
result.sha256 = hash.digest('hex')
if (kernel) {
    const source = compile(path.resolve(kernel),false)
    const {stats,sha256} = analyze(source)
    assert(stats.functions >= 400 && stats.instructions >= 100000 &&
        stats.stackPhis > 0 && stats.slotPhis > 0 && stats.directCalls > 0,
        '完整编译器压力样本规模或覆盖不足')
    result.compiler = {stats,sha256,irSHA256:createHash('sha256').update(JSON.stringify(source)).digest('hex')}
}
if (report) fs.writeFileSync(report,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
console.log(JSON.stringify(result))
