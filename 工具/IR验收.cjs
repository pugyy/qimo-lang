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
function rejects(ir, edit) {
    const bad = structuredClone(ir)
    const blocks = bad.functions?.flatMap(f=>f.blocks) || bad.blocks
    edit(bad, blocks, blocks.flatMap(b=>b.instructions))
    assert.throws(()=>verify(bad), err=>err.constructor === Error)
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
