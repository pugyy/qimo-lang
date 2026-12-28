'use strict'
// 生产 IR 的 State SSA 记录副作用顺序。本检查独立重建托管值栈、帧槽及判别寄存器，
// 不把 arg0..2（运行库的机器参数）误作源语言传参。先执行全部原有结构验证。
const {createHash} = require('node:crypto')
const {verify} = require('./编译检查.cjs')
const {signature} = require('./调用检查.cjs')

const compare = new Set(['i64.eq','i64.ne','i64.lt.s','i64.gt.s','i64.le.s','i64.ge.s'])
const integer = new Set(['i64.add.checked','i64.sub.checked','i64.mul.checked','i64.div.checked',
    'i64.rem.checked','i64.and','i64.or','i64.xor','i64.shl.checked','i64.shr.s.checked'])
const stops = new Set([15,119,296])
const unknown = '?'

function need(ok, fn, block, id, reason) {
    if (!ok) throw Error('函数 '+fn.id+' 块 '+block+' 指令 '+id+' '+reason)
}
function decode(code, op) {
    const args = op.inputs.slice(1).map(id=>code[id-1])
    const [x,y,z] = args
    return {t:signature(Number(op.value)), args,
        a:x && x.op !== 'arg0.i64' ? Number(x.value) : undefined,
        b:y && Number(y.value), c:z && Number(z.value)}
}

// 可正常返回的最小不动点。递归调用处挂起后缀，首个可达返回唤醒等待方。
// 不以无条件报错之后的占位指令推断返回宽度，也不因未见递归基例而假定返回。
function signatures(ir) {
    const table = new Map(), queue = []
    function enter(f, block) {
        if (!f.live.has(block)) {
            f.live.add(block)
            queue.push({f,block,from:0})
        }
    }
    for (const fn of ir.functions) {
        const code = fn.blocks.flatMap(b=>b.instructions)
        const calls = new Map()
        let params
        for (const op of code) if (op.op === 'call') {
            const d = decode(code,op)
            calls.set(op.id,d)
            if (d.t === 1 && d.args[2].op === 'const2') params = d.a
        }
        const f = {fn,params,calls,returns:null,live:new Set(),waiters:[],callers:new Set(),
            incoming:fn.blocks.map(()=>new Set()),cuts:new Map()}
        table.set(fn.id,f)
        enter(f,0)
    }
    walk: for (const {f,block,from} of queue) {
        const {fn} = f, {instructions,successors} = fn.blocks[block]
        for (let i=from;i<instructions.length;i++) {
            const op = instructions[i]
            if (op.op === 'return') {
                const d = f.calls.get(op.id-1), n = d.t === 72 ? d.a+1 : 1
                need(f.returns === null || f.returns === n,fn,block,op.id,'不同出口返回宽度冲突')
                if (f.returns === null) {
                    f.returns = n
                    for (const w of f.waiters) queue.push(w)
                    f.waiters.length = 0
                }
                continue walk
            }
            if (op.op !== 'call') continue
            const {t,a} = f.calls.get(op.id)
            if (t === 24 || t === 23 && stops.has(a)) {
                f.cuts.set(block,op.id)
                continue walk
            }
            if (t >= 100) {
                const target = table.get(t)
                target.callers.add(f)
                if (target.returns === null) {
                    target.waiters.push({f,block,from:i+1})
                    continue walk
                }
            }
        }
        need(successors.length,fn,block,instructions.at(-1)?.id || 0,'正常路径缺少返回或退出')
        for (const j of successors) {
            f.incoming[j].add(block)
            enter(f,j)
        }
    }
    for (const f of table.values()) for (const w of f.waiters)
        w.f.cuts.set(w.block,w.f.fn.blocks[w.block].instructions[w.from-1].id)
    return table
}

// 一条边携带完整的帧链。首次进入合流块时为每个位置预留稳定的名字，
// 回边只补输入，不会无止境创建新定义；单前驱块直接复用已有名字。
function analyzeFunction(ir, table, f, stats) {
    const {fn,params,returns,calls,cuts,live,incoming} = f
    const defs = new Map(), trace = [], checks = [], entries = [], queue = []
    let block = 0, id = 0, frames, step, onFailure
    function check(ok,why) { need(ok,fn,block,id,why) }
    function define(name,source,kind,extra) {
        check(!defs.has(name),'重复定义 '+name)
        defs.set(name,{id:name,block,instruction:id,source,kind,...extra})
        return name
    }
    function putEdge(to) {
        const n = incoming[to].size
        const dest = entries[to]
        if (!dest) {
            queue.push(to)
            entries[to] = frames.map(({frame,stack,slots})=>{
                function copy(xs,area) {
                    if (n === 1) return xs.slice()
                    return xs.map((value,index)=>{
                        const name = 'p'+to+'.'+frame+'.'+area[0]+index
                        return define(name,'phi',null,{block:to,instruction:0,frame,area,index,inputs:[{block,value}]})
                    })
                }
                return {frame,stack:copy(stack,'values'),slots:copy(slots,'locals')}
            })
            return
        }
        check(frames.length === dest.length,'合流到块 '+to+' 的帧深度冲突')
        for (const [i,src] of frames.entries()) {
            const out = dest[i]
            check(src.frame === out.frame && src.slots.length === out.slots.length,'合流到块 '+to+' 的帧身份冲突')
            check(src.stack.length === out.stack.length,'合流到块 '+to+' 的值栈高度冲突，已有 '+out.stack.length+'，传入 '+src.stack.length)
            for (const k of ['stack','slots']) for (const [j,value] of src[k].entries())
                defs.get(out[k][j]).inputs.push({block,value})
        }
    }
    function pop(n) {
        const s = frames.at(-1).stack
        check(n <= s.length,'值栈下溢，需要 '+n+'，现有 '+s.length)
        const args = s.splice(s.length-n,n)
        step.take = args
        return args
    }
    function push(kind,extra) {
        const name = 'v'+id+(step.give.length ? '.'+step.give.length : '')
        step.give.push(define(name,step.op,kind,extra))
        frames.at(-1).stack.push(name)
    }
    function slotNumber(i) {
        const width = frames.at(-1).slots.length
        const offset = i >= 8192 ? width-1-(i-8192) : i
        check(offset >= 0 && offset < width,'帧槽越界 '+i)
        return offset
    }
    function read(i) {
        const value = frames.at(-1).slots[slotNumber(i)]
        step.reads ||= []
        step.reads.push({slot:i,value})
        return value
    }
    function write(i,value) {
        frames.at(-1).slots[slotNumber(i)] = value
        step.writes ||= []
        step.writes.push({slot:i,value})
    }
    function update(i,kind=unknown) {
        write(i,define('s'+id+'.'+i,'slot',kind,{slot:i}))
    }
    function requireKind(value,kind) { checks.push({value,kind,block,id}) }
    function predicate(kind) { step.register = define('r'+id,'register',kind) }
    function transfer(op) {
        if (op.op === 'if_zero' || op.op === 'switch') {
            step.condition = 'r'+(id-1)
            requireKind(step.condition,op.op === 'if_zero'?'predicate':'index')
            if (op.op === 'switch') stats.switches++
            return
        }
        if (op.op === 'return') {
            check(frames.length === 1 && frames[0].stack.length === returns,'返回帧或结果宽度错误')
            step.results = frames[0].stack.slice()
            return
        }
        if (op.op === 'enter' || op.op === 'jump') return
        if (integer.has(op.op) || compare.has(op.op)) {
            for (const x of pop(2)) requireKind(x,'i64')
            push(compare.has(op.op)?'bool':'i64')
            stats.integerOps++
            return
        }
        check(op.op === 'call','值流尚未建模的指令 '+op.op)
        const {t,args,a,b,c} = calls.get(id)
        step.target = t
        if (t >= 100) {
            const callee = table.get(t)
            pop(callee.params)
            stats.directCalls++
            for (const [i,kind] of callee.returnKinds.entries()) push(kind,{callee:t,result:i})
            return
        }
        // 以下签名与本机/对象、分派、函值、任务、运行库等的压、弹对应。
        switch (t) {
        case 0: case 9: case 25: case 26: case 37: case 42: case 43:
        case 61: case 62: case 63:
            return
        case 1: {
            const slots = pop(a).slice()
            step.capacity = b
            if (b > a) {
                const empty = define('u'+id,'empty',unknown)
                while (slots.length < b) slots.push(empty)
            }
            frames.push({frame:id,slots,stack:[]})
            if (args[2].op === 'arg2.zero') stats.temporaryFrames++
            return
        }
        case 2: case 72: {
            const width = t === 72 ? a+1 : 1
            const result = pop(width)
            check(!frames.at(-1).stack.length,'退帧时值栈仍有未消费的值')
            frames.pop()
            step.give = result.slice()
            for (const x of result) frames.at(-1).stack.push(x)
            if (t === 72) stats.mutableReturns++
            return
        }
        case 3: case 29: push(null,{alias:read(a)}); return
        case 4: write(a,pop(1)[0]); return
        case 5: case 38: pop(1); return
        case 6: push('i64',{literal:args[0].value}); return
        case 7: push('bool',{literal:args[0].value}); return
        case 8: case 51: case 98: push('text'); return
        case 10: requireKind(pop(1)[0],'bool'); predicate('predicate'); return
        case 11: requireKind(pop(1)[0],'bool'); return
        case 12: pop(a); push('list'); return
        case 13: case 14: case 22: case 74: case 79: {
            const depth = b & 255
            if (t === 74) check(depth >= 2 && depth <= 128,'路径层数越界')
            pop(t === 13?1:t === 74?depth+1:t === 79?3:2)
            read(a); update(a); push('unit'); return
        }
        case 15: case 75: requireKind(pop(2)[1],'i64'); push(unknown); return
        case 16: case 76: pop(1); push(unknown); return
        case 17: pop(1); push('i64'); return
        case 18: pop(1); push(unknown); return
        case 19: {
            const operands = pop(2)
            if (a >= 5 && a <= 10) push('bool')
            else push(null,{binary:operands})
            return
        }
        case 20: requireKind(pop(1)[0],'bool'); push('bool'); return
        case 21: pop(a); push('unit'); return
        case 23:
            check(b <= 3,'内置参数数目越界')
            pop(b)
            step.builtin = a
            // 容器修改取第一个托管整数为槽号。无法静态定位时保守地更新所有槽。
            if (a >= 285 && a <= 290) {
                const slot = defs.get(step.take[0])?.literal
                if (slot !== undefined) {
                    read(Number(slot))
                    update(Number(slot))
                } else {
                    step.slotEffectUnknown = true
                    stats.opaqueSlotEffects++
                    for (let i=0;i<frames.at(-1).slots.length;i++) {
                        read(i)
                        update(i)
                    }
                }
            }
            if (!stops.has(a)) push(unknown)
            return
        case 24:
            check(frames.length === 2 && !frames.at(-1).stack.length,'入口退出时值栈不为空或帧未闭合')
            return
        case 30: case 70:
            if (t === 70) check(b >= 1 && b <= 256,'拼接宽度越界')
            pop(t === 30?1:b); read(a); update(a,'text'); return
        case 31: case 40: pop(t === 31?4:2); push('unit'); return
        case 32: case 50: push('f64'); return
        case 33:
            pop(a === 16?1:2)
            push(a === 15?'i64':a >= 5 && a <= 10?'bool':'f64')
            return
        case 34: pop(4); push('list'); return
        case 35: push(unknown); return
        case 36: case 39: {
            const dynamic = args[0].op === 'arg0.zero'
            const count = t === 36 ? b%4096 : (b === 5 || b === 6 ? 2 : 1)
            const values = pop(count+Number(dynamic))
            if (dynamic) requireKind(t === 36 ? values[0] : values.at(-1),'closure:'+(t === 36?count:b === 7?2:1))
            push(unknown)
            return
        }
        case 41: case 64:
            // 判表的轴数与索引只在未导出的表体，无法精确枚举局部槽。
            step.slotEffectUnknown = true
            stats.opaqueSlotEffects++
            push(unknown); return
        case 47: case 48: case 73: case 78: {
            // 序步、双步、分割步仅在成功边写槽。取真失败沿 if_zero 第一条边退出。
            const reads = t === 73 || t === 78 ? [0,1,2,4] : [0,1]
            for (const i of reads) read(a+i)
            if (t !== 48) {
                const edges = fn.blocks[block].successors
                const split = edges.length === 2 && edges[0] !== edges[1] &&
                    fn.blocks[block].instructions.at(-1).id === id+1
                if (split) {
                    onFailure = frames.at(-1).slots.slice()
                    step.writesOn = edges[1]
                } else {
                    step.slotEffectUnknown = true
                    stats.opaqueSlotEffects++
                }
                for (let i=t === 47?1:t === 78?2:0;i<(t === 47?3:5);i++)
                    update(a+i,split && t === 47 && i === 1?'i64':
                        split && t === 78?(i === 3?'text':'i64'):unknown)
            }
            predicate('predicate')
            return
        }
        case 49: requireKind(read(a),'i64'); update(a,'i64'); return
        case 52: pop(1); predicate('index'); return
        case 53: {
            // 报告仅公开交换表的长度和摘要。交换不改变高度，但不能猜测参数次序。
            const bytes = ir.constants[a].bytes
            check(bytes%2 === 1 && bytes <= 511,'换参表长度无效')
            if (bytes > 1) {
                const n = frames.at(-1).stack.length
                check(n >= 2,'换参时值栈下溢')
                pop(n)
                for (let i=0;i<n;i++) push(unknown,{orderUnknown:true})
                stats.permutations++
            }
            return
        }
        case 54: pop(a); push('record'); return
        case 65:
            pop(b)
            step.callee = args[0].op === 'closure'?a:signature(a)
            push('closure:'+(c-b),{callee:step.callee,captures:b})
            stats.closureBinds++
            return
        case 66: case 67: {
            const fnValue = pop(a+1)[0]
            if (t === 66) {
                requireKind(fnValue,'closure:'+a)
                stats.indirectCalls++
                push(unknown)
            } else {
                requireKind(fnValue,'bind:'+a)
                push(null,{rebind:fnValue,bound:a})
                stats.closureBinds++
            }
            return
        }
        case 68: requireKind(pop(3)[2],'closure:2'); push(unknown); return
        case 69: check(a >= 1 && a <= 256,'拼接宽度越界'); pop(a); push('text'); return
        case 71:
            for (let i=0;i<b;i++) write(a+i,define('u'+id+'.'+i,'empty',unknown))
            return
        case 80: case 81: read(a); if (t === 81) requireKind(read(b),'i64'); push(unknown); return
        default: throw Error('值流尚未建模的运行库调用 '+t+'，函数 '+fn.id+' 指令 '+id)
        }
    }
    queue.push(0)
    entries[0] = [{frame:0,slots:[],stack:Array.from({length:params},(_,i)=>define('a'+i,'parameter',unknown,{index:i}))}]
    const blocks = []
    for (const b of queue) {
        block = b
        onFailure = undefined
        // 后到的前驱仍要读取入口快照，不能让当前块的写槽和退帧修改它。
        frames = entries[b].map(x=>({frame:x.frame,stack:x.stack.slice(),slots:x.slots.slice()}))
        const src = fn.blocks[b], cut = cuts.get(b)
        const record = {id:b,predecessors:[...incoming[b]].sort((x,y)=>x-y),
            heights:frames.map(f=>f.stack.length),successors:cut ? [] : [...new Set(src.successors)]}
        if (cut !== undefined) record.stop = cut
        blocks.push(record)
        for (const op of src.instructions) {
            id = op.id
            stats.liveInstructions++
            if (op.type !== 'state' && op.type !== 'void') continue
            step = {block:b,id,op:op.op,frame:frames.at(-1).frame,take:[],give:[]}
            transfer(op)
            step.height = frames.at(-1).stack.length
            stats.maxHeight = Math.max(stats.maxHeight,step.height)
            trace.push(step)
            if (cut === id) {
                if (step.target !== 24) stats.nonReturningCalls++
                break
            }
        }
        const slots = frames.at(-1).slots
        for (const j of record.successors) {
            frames.at(-1).slots = onFailure && j === src.successors[0] ? onFailure : slots
            putEdge(j)
        }
        stats.liveEdges += record.successors.length
    }
    check(queue.length === live.size,'值流与可返回性分析的可达集不一致')
    stats.liveBlocks += queue.length
    for (const x of defs.values()) if (x.inputs) {
        check(x.inputs.length === incoming[x.block].size,'phi 输入边缺失 '+x.id)
        x.inputs.sort((a,b)=>a.block-b.block)
    }
    const definitions = solve(defs,trace,checks,fn,stats)
    const exits = trace.filter(op=>op.results)
    const returnKinds = Array.from({length:returns || 0},(_,i)=>{
        const kinds = new Set(exits.map(op=>defs.get(op.results[i]).kind))
        return kinds.size === 1 ? kinds.values().next().value : unknown
    })
    return {id:fn.id,name:fn.name,params,returns,returnKinds,blocks,trace,definitions}
}

// 消除只有同一来源的占位 phi（允许回边引用自己），保留每条真正合流边。
// 反向索引使某个 phi 折叠后只需重查使用它的邻居。
function fold(defs) {
    const aliases = new Map(), users = new Map(), queue = []
    function canonical(x) {
        let y = x
        while (aliases.has(y)) y = aliases.get(y)
        if (x !== y) aliases.set(x,y)
        return y
    }
    for (const phi of defs.values()) if (phi.inputs) {
        queue.push(phi)
        for (const {value} of phi.inputs) {
            if (!users.has(value)) users.set(value,new Set())
            users.get(value).add(phi)
        }
    }
    for (const phi of queue) {
        if (aliases.has(phi.id)) continue
        const values = new Set(phi.inputs.map(x=>canonical(x.value)))
        values.delete(phi.id)
        if (values.size !== 1) continue
        const [value] = values
        aliases.set(phi.id,value)
        defs.delete(phi.id)
        if (!users.has(value)) users.set(value,new Set())
        for (const x of users.get(phi.id) || []) {
            users.get(value).add(x)
            queue.push(x)
        }
        users.delete(phi.id)
    }
    return canonical
}

// 类型格：未到达 < 任一确定事实 < 未知。回边的暂缺输入不覆盖其它边的事实；
// 任何真实未知或分歧都会使结果升至未知。只在队列收敛后拒绝确定的冲突。
function solve(defs,trace,checks,fn,stats) {
    const canonical = fold(defs)
    const queue = []
    function use(name,where) {
        const value = canonical(name), d = defs.get(value)
        if (!d) throw Error('函数 '+fn.id+' 缺少值定义 '+name)
        d.uses ||= []
        d.uses.push(where)
        stats.uses++
        return value
    }
    for (const d of defs.values()) {
        d.uses ||= []
        if (d.inputs) {
            stats[d.area === 'locals'?'slotPhis':'stackPhis']++
            for (const edge of d.inputs) edge.value = use(edge.value,{phi:d.id,predecessor:edge.block})
        }
        if (d.alias) d.alias = canonical(d.alias)
        if (d.rebind) d.rebind = canonical(d.rebind)
        if (d.binary) d.binary = d.binary.map(canonical)
        if (d.kind === null) queue.push(d)
    }
    for (const op of trace) {
        function operand(role,index) { return {instruction:op.id,block:op.block,role,index} }
        op.take = op.take.map((v,i)=>use(v,operand('take',i)))
        op.give = op.give.map(canonical)
        if (op.results) op.results = op.results.map((v,i)=>use(v,operand('result',i)))
        for (const x of op.reads || []) {
            x.value = use(x.value,operand('read',x.slot))
            if ([3,29,80,81].includes(op.target))
                need(defs.get(x.value).source !== 'empty',fn,op.block,op.id,'读取缺少定义的槽 '+x.slot)
        }
        for (const x of op.writes || []) x.value = canonical(x.value)
        if (op.condition) op.condition = use(op.condition,operand('condition',0))
    }
    const dependents = new Map()
    for (const d of queue) {
        const names = d.inputs ? d.inputs.map(e=>e.value) : d.binary || [d.alias || d.rebind]
        for (const x of names) {
            if (!dependents.has(x)) dependents.set(x,[])
            dependents.get(x).push(d)
        }
    }
    function infer(d) {
        if (d.alias) return defs.get(d.alias).kind
        if (d.binary) {
            const kinds = d.binary.map(x=>defs.get(x).kind)
            if (kinds.includes(null)) return null
            return kinds.every(k=>k === 'i64')?'i64':unknown
        }
        if (d.rebind) {
            const k = defs.get(d.rebind).kind
            if (k === null) return null
            return k.startsWith('closure:')?'closure:'+(Number(k.slice(8))-d.bound):unknown
        }
        let result = null
        for (const x of d.inputs) {
            const k = defs.get(x.value).kind
            if (k !== null && result !== null && k !== result) return unknown
            if (k !== null) result = k
        }
        return result
    }
    for (const d of queue) {
        const next = infer(d)
        if (d.kind === next) continue
        d.kind = next
        for (const user of dependents.get(d.id) || []) queue.push(user)
    }
    for (const d of defs.values()) {
        if (d.kind === null) d.kind = unknown
        if (d.kind === unknown) stats.opaqueValues++
    }
    for (const {value,kind,block,id} of checks) {
        const name = canonical(value), actual = defs.get(name).kind
        if (actual === unknown) {
            stats.unprovenInputs++
            continue
        }
        const matches = kind.startsWith('bind:') ?
            actual.startsWith('closure:') && Number(actual.slice(8)) >= Number(kind.slice(5)) : kind === actual
        need(matches,fn,block,id,'值 '+name+' 需要 '+kind+'，实际 '+actual)
        stats.provenInputs++
    }
    stats.definitions += defs.size
    return [...defs.values()]
}

// 普通直调的每个返回位置只有所有出口都能证明同一类型时才收紧。
// 递归环无独立证据时保持未知。只保留函数摘要，更新后重排依赖它的调用者。
function propagateReturns(ir,table,scratch) {
    const queue = [], pending = new Set()
    function enqueue(f) {
        if (f.returns !== null && f.callers.size && !pending.has(f)) {
            pending.add(f)
            queue.push(f)
        }
    }
    for (const f of table.values()) {
        f.returnKinds = Array(f.returns || 0).fill(unknown)
        enqueue(f)
    }
    for (const f of queue) {
        pending.delete(f)
        const {returnKinds} = analyzeFunction(ir,table,f,scratch)
        if (returnKinds.every((k,i)=>k === f.returnKinds[i])) continue
        if (f.returnKinds.some((k,i)=>k !== unknown && k !== returnKinds[i]))
            throw Error('函数 '+f.fn.id+' 返回类型摘要未单调收敛')
        f.returnKinds = returnKinds
        for (const caller of f.callers) enqueue(caller)
    }
}

// 按函数流式生成报告。默认不保留完整图，查询一个函数仍须验证其余所有函数。
function analyze(ir,{functionId,onFunction}={}) {
    const shape = verify(ir)
    const table = signatures(ir), hash = createHash('sha256')
    const stats = {functions:shape.functions,blocks:shape.blocks,edges:shape.edges,instructions:shape.instructions,
        liveBlocks:0,liveEdges:0,liveInstructions:0,nonReturningCalls:0,maxHeight:0,
        definitions:0,uses:0,slotPhis:0,stackPhis:0,integerOps:0,switches:0,directCalls:0,
        indirectCalls:0,closureBinds:0,mutableReturns:0,temporaryFrames:0,permutations:0,
        opaqueValues:0,opaqueSlotEffects:0,provenInputs:0,unprovenInputs:0}
    propagateReturns(ir,table,{...stats})
    let selected
    for (const f of table.values()) {
        const report = analyzeFunction(ir,table,f,stats)
        hash.update(JSON.stringify(report)+'\n')
        if (functionId === f.fn.id) selected = report
        if (onFunction) onFunction(report)
    }
    if (functionId !== undefined && !selected) throw Error('不存在的函数 '+functionId)
    return {schema:'qimo/value-flow/1',stats,sha256:hash.digest('hex'),function:selected}
}
module.exports = {analyze}

if (require.main === module) {
    try {
        const [file,...args] = process.argv.slice(2)
        const usage = '用法 node 工具/ir/值流检查.cjs IR.json [--function 函数号 [--block 块号 | --instruction 指令号 | --value 值名]]'
        const [flag,num,key,arg] = args
        if (!file || args.length && (flag !== '--function' || !Number.isSafeInteger(Number(num)) ||
            args.length !== 2 && (args.length !== 4 || !['--block','--instruction','--value'].includes(key)))) throw Error(usage)
        const ir = JSON.parse(require('node:fs').readFileSync(file,'utf8'))
        const result = analyze(ir,{functionId:flag && Number(num)})
        if (key) {
            const f = result.function
            if (key === '--value') {
                f.definitions = f.definitions.filter(x=>x.id === arg)
                if (!f.definitions.length) throw Error('不存在的值 '+arg)
                const d = f.definitions[0]
                f.trace = f.trace.filter(x=>x.id === d.instruction || d.uses.some(use=>use.instruction === x.id))
                f.blocks = f.blocks.filter(x=>x.id === d.block)
            } else {
                const selected = Number(arg), byBlock = key === '--block'
                f.trace = f.trace.filter(x=>(byBlock?x.block:x.id) === selected)
                const b = byBlock ? selected : f.trace[0]?.block
                f.blocks = f.blocks.filter(x=>x.id === b)
                if (!f.blocks.length) throw Error('不存在或未执行的值流位置 '+arg)
                const values = new Set(f.trace.flatMap(x=>[...x.take,...x.give,...(x.results || []),x.condition,x.register,
                    ...(x.reads || []).map(r=>r.value),...(x.writes || []).map(w=>w.value)]))
                f.definitions = f.definitions.filter(x=>values.has(x.id) || byBlock && x.block === b)
            }
        }
        console.log(JSON.stringify(result,null,2))
    } catch (e) { console.error(e.message); process.exitCode = 1 }
}
