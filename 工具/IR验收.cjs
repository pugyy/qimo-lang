'use strict'
// Validate the actual compiler output, without running any of the input projects.
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const {verify} = require('./IR验证.cjs')
const root = path.resolve(__dirname, '..')
const [tool,catalog,report,...more] = process.argv.slice(2)
assert(tool && !more.length,'用法 node 工具/IR验收.cjs 工具 [catalog.json [ir.json]]')
const read = p => JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''))
const compiler = path.resolve(tool)
const result = {schema:'qimo/ir-check/1', entries:0, blocks:0, instructions:0, edges:0, merges:0, negative:0}
const hash = createHash('sha256')
const seen = new Set()
function run(args, ok=true) {
    const r = cp.spawnSync(compiler, ['中间码', ...args], {cwd:root, encoding:'utf8',
        timeout:90000, windowsHide:true, maxBuffer:32<<20})
    if (r.error) throw r.error
    assert(!r.signal && (ok ? r.status === 0 : r.status > 0), args.join(' ')+'\n'+r.stderr.slice(0,512))
    return r.stdout.trim()
}
function check(source, test=false) {
    const args = [source,...(test?['--测试']:[]),'--json']
    const ir = JSON.parse(run(args))
    assert.equal(ir.test,test)
    let counts
    try {counts = verify(ir)}
    catch (err) {throw Error(args.join(' ')+' '+err.message)}
    const key = source + '/' + test
    if (!seen.has(key)) {
        hash.update(JSON.stringify([key,ir])+'\n')
        for (const k of ['blocks','instructions','edges','merges']) result[k]+=counts[k]
        result.entries++
        seen.add(key)
    }
    return ir
}
function rejects(ir, edit, reason) {
    const bad = structuredClone(ir)
    const blocks = bad.functions?.flatMap(f=>f.blocks) || bad.blocks
    edit(bad, blocks, blocks.flatMap(b=>b.instructions))
    assert.throws(()=>verify(bad), err=>err.constructor === Error && (!reason || reason.test(err.message)))
    result.negative++
}
const sample = read(path.join(__dirname, 'ir', '样例.json'))
verify(sample)
rejects(sample,(_,b)=>b[0].instructions[0].value='1')
rejects(sample,(_,b)=>b[3].instructions.reverse())
rejects(sample,(_,b)=>b[3].instructions[0].incoming[0].value='v4')
rejects(sample,(_,b)=>b[3].instructions[1].left='v3')
const file = '工具/ir/分支与捕获.qm'
const ir = check(file)
assert.deepEqual(JSON.parse(run([file,'--json'])), ir)
assert.match(run([file]),/合流/)
run([file,'--测试','--测试'], false)
run([file,'--json','--json'], false)
run([file,'--unknown'], false)
const selection = check('示例/分辨.qm',true)
check(file,true)
check('示例/精确计费.qm')
assert.equal(ir.schema,'qimo/ir/2')
assert(!JSON.stringify(ir).includes('常量只记录摘要'))
rejects(ir,doc=>doc.entry=0)
rejects(ir,doc=>doc.constants[0].sha256='0'.repeat(63))
rejects(ir,doc=>doc.functions[1].id=100)
rejects(ir,(_,b)=>b[0].reachable=false)
rejects(ir,(_,b)=>b[0].successors.push(100000000))
rejects(ir,(_,b)=>b.find(b=>b.predecessors.length>1).predecessors.pop())
rejects(ir,(_,b)=>b.find(b=>b.phi.inputs.length).phi.inputs[0].value=0)
rejects(ir,(_,b)=>b[0].phi.id++)
rejects(ir,(_,b)=>b[0].exit++)
rejects(ir,(_,b,code)=>code[1].id=1)
rejects(ir,(_,b,code)=>code[1].type='i64')
rejects(ir,(_,b,code)=>code[1].inputs[0]=code[1].id)
rejects(ir,(_,b,code)=>code.find(i=>i.inputs.length===4).inputs.reverse())
rejects(ir,(_,b,code)=>code.find(i=>i.op==='closure').value='100')
rejects(ir,(_,b,code)=>code.find(i=>i.op==='arg0.i64').value='9223372036854775808')
rejects(ir,(_,b,code)=>code.find(i=>i.type==='constant').value='9999999')
rejects(ir,(_,b,code)=>code.find(i=>i.op==='if_zero').op='jump')
rejects(selection,(_,b,code)=>code.find(i=>i.op==='switch').op='return')

// 只改变一个调用约定或一条边，保留其余定义编号和输入关系。
const call = (code,target) => code.find(i=>i.op==='call' && i.value===String(target))
const arg = (code,target,slot) => {
    const use=call(code,target)
    return code.find(i=>i.id===use.inputs[slot+1])
}
const flat = fn => fn.blocks.flatMap(b=>b.instructions)
rejects(ir,doc=>delete doc.closureStart,/闭包起始编号/)
rejects(ir,doc=>doc.constants[0].bytes=0,/常量池/)
rejects(ir,doc=>doc.constants[0].sha256='0'.repeat(64),/帧名/)
rejects(ir,doc=>doc.functions[1].name='别名',/帧名/)
rejects(ir,doc=>Object.assign(arg(flat(doc.functions[0]),1,2),{op:'arg2.u32',type:'i64'}),/运行库签名/)
rejects(ir,doc=>arg(flat(doc.functions[1]),1,0).value='4294967295',/帧大小/)
rejects(ir,doc=>arg(flat(doc.functions[1]),3,0).value='99',/帧边界/)
rejects(ir,doc=>{
    const c=flat(doc.functions[1])
    arg(c,48,0).value=String(Number(arg(c,1,1).value)-1)
},/帧边界/)
rejects(ir,doc=>arg(flat(doc.functions[1]),65,1).value='999',/捕获数量/)
rejects(ir,doc=>arg(flat(doc.functions[1]),65,2).value='3',/回调参数总数/)
rejects(ir,(_,b,code)=>code.find(i=>i.op==='closure').op='symbol',/具名符号/)
rejects(ir,(_,b,code)=>Object.assign(code.find(i=>i.op==='i64.add.checked'),
    {op:'call',value:'102'}),/直接调用/)
rejects(ir,(_,b,code)=>call(code,48).value='3',/判别值/)
rejects(selection,(_,b,code)=>call(code,52).value='8',/判别值/)
rejects(ir,(_,b,code)=>code.find(i=>i.op==='call' && Number(i.value)>=9000000).value='9999999',/内置调用编号/)
const layered=check('工具/ir/函数与临时帧.qm')
assert.equal(layered.closureStart,106)
assert.deepEqual(layered.functions.map(f=>f.id),[100,102,103,104,105,106,107])
assert.equal(layered.functions[1].name,'匿名函数')
const width = f => Number(arg(flat(f),1,1).value)
assert.deepEqual(layered.functions.slice(-3).map(width),[1,2,3])
const integer=check('工具/ir/整数边界.qm')
const typed=integer.functions.flatMap(flat).filter(i=>i.op.startsWith('i64.'))
assert.deepEqual([...new Set(typed.map(i=>i.op))].sort(),
    'i64.add.checked i64.sub.checked i64.mul.checked i64.div.checked i64.rem.checked i64.eq i64.ne i64.lt.s i64.gt.s i64.le.s i64.ge.s i64.and i64.or i64.xor i64.shl.checked i64.shr.s.checked'.split(' ').sort())
assert(typed.every(i=>i.type==='state' && i.inputs.length===1 && i.value===''))
rejects(integer,(_,b,code)=>code.find(i=>i.op==='i64.shr.s.checked').value='64',/额外数据/)
rejects(integer,(_,b,code)=>code.find(i=>i.op==='i64.div.checked').op='i64.div',/操作或类型无效/)
const siblings=check('工具/ir/闭包边界.qm')
assert.deepEqual(siblings.functions.map(width),[0,4,6,2])
rejects(layered,doc=>arg(flat(doc.functions[0]),65,0).value='102',/回调参数总数/)
rejects(layered,doc=>arg(flat(doc.functions[0]),39,1).value='7',/回调参数总数/)
rejects(layered,doc=>arg(flat(doc.functions.at(-2)),65,0).value='106',/闭包编号/)
rejects(layered,doc=>{
    const c=flat(doc.functions[0])
    // 归并帧只有三个槽，外层入口的第 4 个槽在此不可见。
    const inner=c.slice(c.findIndex(i=>i.op==='arg2.zero'))
    arg(inner,4,0).value='3'
},/帧边界/)
rejects(layered,doc=>{
    // 在编译器剔除的编号上构造孤立递归，单看全表引用计数找不到它。
    const extra=structuredClone(doc.functions[1])
    extra.id=101
    Object.assign(flat(extra).find(i=>i.op==='i64.add.checked'),{op:'call',value:'101'})
    doc.functions.splice(1,0,extra)
},/入口不可达/)
if (catalog) {
    const c=read(catalog)
    assert.equal(c.schema,'qimo/platform/2')
    for (const {source,entry} of c.rows) {
        assert(['main','tests'].includes(entry))
        check(source,entry==='tests')
    }
}
result.sha256=hash.digest('hex')
console.log('通过  生产 CFG / SSA',result)
if (report) fs.writeFileSync(report, JSON.stringify(result,null,2)+'\n',{flag:'wx'})
