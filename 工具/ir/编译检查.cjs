'use strict'
// qimo/ir/2 is the compiler's block IR. All values are local to a block,
// except the state transferred through an explicitly labelled phi edge.
// Reconstructing the producer's operand slots and every incoming edge avoids
// accepting a well-typed yet stale definition from another path.
const ops = new Map()
for (const [type, names] of [
    ['state', 'call i64.add.checked i64.sub.checked i64.mul.checked'],
    ['void', 'enter jump if_zero switch return'],
    ['i64', 'arg0.u32 arg1.u32 arg0.i64 arg0.zero arg2.zero arg2.u32'],
    ['function', 'closure symbol'],
    ['constant', 'const0 const1 const2']
]) for (const op of names.split(' ')) ops.set(op, type)
const arity = [
    0,3,0,1,1,0,1,1,1,1, 0,1,1,1,1,0,1,0,1,1,
    0,1,1,2,0,0,1,0,0,1, 1,1,1,1,1,0,2,0,1,2,
    1,1,1,1,1,2,0,1,1,1, 1,1,1,1,2,1,2,1,3,1,
    2,1,1,0,1,3,1,1,0,1, 2,2,1,1,2,0,1,0,1,2
]
function signature(label) {
    if (label >= 9000000) return 23
    if (label === 8000021) return 21
    if (label >= 5000000) return label - 5000000
    if (label >= 4000000) return label - 4000000
    return label
}
function need(value, where, msg) {
    if (!value) throw Error(where + ' ' + msg)
}
const uint = n => Number.isSafeInteger(n) && n >= 0
const same = (a,b) => Array.isArray(a) && a.length === b.length && b.every((x,i) => a[i] === x)
const number = (s, max) => /^(0|[1-9][0-9]{0,9})$/.test(s) && Number(s) <= max
function verify(ir) {
    need(ir && ir.schema === 'qimo/ir/2' && typeof ir.test === 'boolean' && ir.entry === 100, '文档', '版本、入口或模式无效')
    need(Array.isArray(ir.constants) && Array.isArray(ir.functions) && ir.functions.length > 0, '文档', '缺少常量池或函数表')
    const hashes = new Set()
    for (const c of ir.constants) {
        need(c && uint(c.bytes) && typeof c.sha256 === 'string' && /^[0-9a-f]{64}$/.test(c.sha256) &&
            !hashes.has(c.sha256), '常量池', '条目无效或重复')
        hashes.add(c.sha256)
    }
    const ids = new Set(), closures = new Set(), refs = new Set([ir.entry])
    let last = 99
    for (const f of ir.functions) {
        need(f && uint(f.id) && f.id > last && typeof f.name === 'string' &&
             Array.isArray(f.blocks) && f.blocks.length, '函数表', '编号、名字或基本块无效')
        ids.add(f.id)
        last = f.id
    }
    need(ids.has(ir.entry), '函数表', '找不到入口')
    const out = {schema: ir.schema, name: ir.test?'测试':'主程序', functions:ids.size, constants:hashes.size,
        blocks:0, edges:0, instructions:0, values:0, merges:0, unreachable:0}
    for (const fn of ir.functions) {
        const blocks = fn.blocks, total = blocks.length
        const name = '函数 ' + fn.id
        const preds = Array.from({length:total}, () => new Set())
        let n = 0
        for (const [b, block] of blocks.entries()) {
            need(block && block.id === b && Array.isArray(block.successors) &&
                Array.isArray(block.instructions) && block.phi && Array.isArray(block.phi.inputs), name, '块编号或列表无效')
            for (const j of block.successors) {
                need(uint(j) && j < total, name, '跳转到不存在的块')
                preds[j].add(b)
            }
            n += block.instructions.length
        }
        need(!preds[0].size && n && blocks[0].instructions[0]?.op === 'enter', name, '无效的入口帧')
        const queue = [0], seen = new Set(queue)
        for (const b of queue) for (const j of blocks[b].successors)
            if (!seen.has(j)) {seen.add(j); queue.push(j)}
        out.blocks += total
        out.unreachable += total - seen.size
        out.instructions += n
        out.values += total
        let id = 0
        for (const [b, block] of blocks.entries()) {
            const here = name + ' 块 ' + b
            const {phi, successors:succ, instructions:code} = block
            need(block.reachable === seen.has(b), here, '可达性不符')
            need(same(block.predecessors, [...preds[b]]), here, '反向边不符')
            need(phi.id === n + 1 + b && phi.inputs.length === preds[b].size, here, '状态入口或合流前驱数错误')
            if (preds[b].size > 1) out.merges++
            for (const [k, p] of block.predecessors.entries()) {
                const e = phi.inputs[k]
                need(e?.block === p && e.value === blocks[p].exit, here, 'phi 必须引用对应前驱的出口状态')
            }
            let state = phi.id
            const slots = [0,0,0]
            let end = 'next'
            for (const [k, inst] of code.entries()) {
                const where = here + ' 指令 ' + (++id)
                need(inst && inst.id === id && ops.has(inst.op) && ops.get(inst.op) === inst.type &&
                    typeof inst.value === 'string', where, '定义编号、操作或类型无效')
                const {op, type, value} = inst
                const args = []
                if (type === 'state' || type === 'void' && op !== 'enter') args.push(state)
                if (type !== 'void') out.values++
                if (type === 'state') {
                    if (op === 'call') {
                        need(number(value, 9999999), where, '调用标号无效')
                        const target = signature(Number(value))
                        const count = target >= 100 || target === 98 ? 0 : arity[target]
                        need(count !== undefined && slots.every((v,i) => (v !== 0) === (i < count)),
                            where, '实参不符合运行库或函数的调用约定')
                        args.push(...slots.slice(0,count))
                        if (target >= 100) refs.add(target)
                        if (target === 24) end = 'exit'
                    } else need(!value && !slots.some(Boolean), where, '算术指令附带额外数据')
                    slots.fill(0)
                    state = id
                } else if (type === 'void') {
                    need(!value && !slots.some(Boolean), where, '控制指令附带额外数据')
                    if (op === 'enter') need(id === 1, where, '重复进入帧')
                    else end = op
                    if (op === 'switch' || op === 'if_zero')
                        need(k > 0 && code[k-1].op === 'call' && state === id-1, where, '分支判别值未定义')
                } else {
                    const slot = type === 'function' ? 0 : Number(op[type === 'constant' ? 5 : 3])
                    need(!slots[slot], where, '重复定义未消费的实参')
                    slots[slot] = id
                    if (type === 'function') {
                        need(number(value, 9999999), where, '符号无效')
                        const dest = op === 'closure' ? Number(value) : signature(Number(value))
                        need(dest > 100 && !closures.has(dest), where, '函数引用或闭包编号无效')
                        if (op === 'closure') {need(dest > fn.id, where, '闭包不能指向外层'); closures.add(dest)}
                        refs.add(dest)
                    } else if (type === 'constant') need(number(value, hashes.size-1), where, '常量编号无效')
                    else if (op.endsWith('.zero')) need(value === '0', where, '零值无效')
                    else if (op.endsWith('.i64')) need(/^(0|-?[1-9][0-9]{0,18})$/.test(value) &&
                        BigInt.asIntN(64, BigInt(value)) === BigInt(value), where, '超出有符号 64 位')
                    else need(number(value, 4294967295), where, '超出无符号 32 位')
                }
                need(same(inst.inputs,args), where, '使用未定义、过期或错误顺序的值')
                need(end === 'next' || k+1 === code.length, where, '终结指令后仍有指令')
            }
            need(state === block.exit && !slots.some(Boolean), here, '出口状态错误或存在跨块未消费的参数')
            out.edges += succ.length
            if (end === 'next') need(b+1 === total ? !code.length && !succ.length :
                code.length > 0 && same(succ,[b+1]), here, '顺序边无效')
            else if (end === 'if_zero') need(succ.length === 2 && succ[1] === b+1, here, '条件分支缺少自然后继')
            else if (end === 'jump') need(succ.length === 1, here, '无条件分支后继数不符')
            else if (end === 'switch') need(succ.length > 0, here, '分辨表为空')
            else need(!succ.length, here, '返回或退出不能带后继')
        }
    }
    for (const id of refs) need(ids.has(id), '函数表', '引用了不存在的函数 ' + id)
    for (const id of ids) need(refs.has(id), '函数表', '无任何引用的函数 ' + id)
    return out
}
module.exports = {verify}
