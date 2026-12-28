'use strict'
// 以生产值图为输入。每个分配站点代表该指令在本函数中的全部执行。
// 一个值可指向多个站点，一个站点可包含多个值。两类边都只增加，不做强更新。
const {analyze: valueFlow} = require('./值流检查.cjs')

const constructors = new Map([
    [12,'list'], [34,'list'], [54,'record'], [65,'closure'], [67,'closure']
])
// 来自本机/运行库.qm、集合、列表、可选、容器修改。清空把新对象写回槽。
const factories = new Map([
    [8,'list'], [14,'list'], [16,'dictionary'], [19,'result'], [20,'result'],
    [28,'dictionary'], [87,'list'], [93,'list'], [94,'list'], [95,'list'], [100,'list'],
    [175,'list'], [176,'list'], [177,'list'], [217,'option'], [218,'option'],
    [221,'option'], [222,'option'], [286,'option'], [287,'option'], [288,'option'], [289,'container']
])
const widths = new Map([
    [0,[16,28,218]], [1,[5,14,19,20,93,94,100,175,217,219,287,289]],
    [2,[8,9,26,87,177,220,221,222,237,286,288,290]], [3,[17,95,176,285]]
].flatMap(([n,ids])=>ids.map(id=>[id,n])))
const outside = Symbol('外部或来源未知')
const budget = Symbol('指向关系超限')
const maxPath = 12, maxFacts = 250000, maxWork = 2000000
const lastBuiltin = 306 // 本机/运行库.qm 的操作值

function at(op,extra) {
    const ref = {block:op.block,instruction:op.id}
    if (op.target !== undefined) ref.target = op.target
    if (op.builtin !== undefined) ref.builtin = op.builtin
    return {...ref,...extra}
}

function inspect(fn,raw) {
    const sites = new Map()
    let opaque
    for (const op of fn.trace) {
        const kind = op.target === 23 ? factories.get(op.builtin) : constructors.get(op.target)
        if (op.target === 23 && widths.has(op.builtin) && widths.get(op.builtin) !== op.take.length &&
            !(op.builtin === 26 && op.take.length === 1))
            throw Error('函数 '+fn.id+' 指令 '+op.id+' 内置 '+op.builtin+' 参数数量不符')
        if (op.slotEffectUnknown) opaque ||= at(op,{reason:'unknown_slots'})
        if (op.target === 23 && op.builtin > lastBuiltin) opaque ||= at(op,{reason:'unknown_builtin'})
        if (!kind) continue
        // 不把未知槽效果中列出的第一个候选误认成清空的写回位置。
        const value = op.builtin !== 289 ? op.give[0] : op.slotEffectUnknown ? null : op.writes[0].value
        const site = at(op,{kind,value})
        if (op.callee !== undefined) site.callee = op.callee
        sites.set(op.id,site)
    }
    const ordered = [...sites.values()].sort((a,b)=>a.instruction-b.instruction)
    if (!ordered.length) return {id:fn.id,name:fn.name,sites:[]}
    if (!opaque) {
        try { solve(fn,raw,sites) }
        catch (e) {
            if (e !== budget) throw e
            opaque = {reason:'analysis_limit'}
        }
    }
    if (opaque) {
        // 不能用尚未收敛的图证明局部。包括未作为显式实参出现的站点。
        const {reason,...sink} = opaque
        for (const site of ordered) site.escape = opaque.instruction ? {reason,sink} : {reason}
    }
    return {id:fn.id,name:fn.name,sites:ordered}
}

function solve(fn,raw,sites) {
    const code = raw.blocks.flatMap(b=>b.instructions)
    const defs = new Map(fn.definitions.map(d=>[d.id,d]))
    const values = new Map(), heap = new Map(), sinks = [], stores = [], queue = []
    // 预算只影响精度。计入动态新边对已到达事实的回放及新的事实传播。
    let work = 0
    function variable() { return {facts:new Map(),listeners:[],targets:new Set()} }
    function value(id) {
        if (!defs.has(id)) throw Error('函数 '+fn.id+' 缺少值定义 '+id)
        if (!values.has(id)) values.set(id,variable())
        return values.get(id)
    }
    function add(v,obj,from,step) {
        if (v.facts.has(obj)) return
        if (queue.length >= maxFacts) throw budget
        // 多保留一步用于识别过长的证据链。截断证据不截断求解。
        const path = !from || obj === outside ? [] :
            !step || from.path.length > maxPath ? from.path : from.path.concat(step)
        const fact = {obj,path,seen:false}
        v.facts.set(obj,fact)
        queue.push({v,fact})
    }
    function dispatch(listener,fact) {
        if (++work > maxWork) throw budget
        listener(fact)
    }
    function watch(v,listener) {
        v.listeners.push(listener)
        for (const fact of v.facts.values()) if (fact.seen) dispatch(listener,fact)
    }
    function copy(src,dest,step) {
        if (src === dest || src.targets.has(dest)) return
        src.targets.add(dest)
        watch(src,fact=>add(dest,fact.obj,fact,step))
    }
    function project(base,dest,op,index) {
        watch(base,({obj})=>{
            if (obj === outside) return add(dest,outside)
            const step = at(op,{action:'load',container:obj.site.value})
            if (index !== undefined && obj.fields) {
                const field = obj.fields[index]
                if (field) copy(field,dest,{...step,index})
                // 修改可能来自任一别名。插入和移除还会改变原有的下标。
                copy(obj.changed,dest,step)
            } else copy(obj.content,dest,step)
        })
    }
    function store(base,src,op,shifts=false) {
        if (src) stores.push({base,src,op})
        watch(base,({obj})=>{
            if (obj === outside) {
                if (src) sink(src,op,'external_store')
                return
            }
            const step = at(op,{action:'store',container:obj.site.value})
            if (shifts && obj.fields) copy(obj.content,obj.changed,step)
            if (src) copy(src,obj.changed,step)
        })
    }
    function sink(v,op,reason,extra) {
        sinks.push({v,reason,sink:at(op,extra)})
    }
    function constant(id) {
        const d = defs.get(id)
        if (d?.kind === 'i64' && d.literal !== undefined && Number.isSafeInteger(Number(d.literal)))
            return Number(d.literal)
    }
    // 状态图中机器实参只用于字段号/常量下标。值和调用实参均取托管值图。
    const machine = (op,i)=>Number(code[code[op.id-1].inputs[i+1]-1].value)
    for (const site of sites.values()) {
        const content = variable()
        const fields = site.target === 12 || site.target === 54
        const obj = {site,content,changed:fields?variable():content}
        if (fields) copy(obj.changed,content)
        heap.set(site.instruction,obj)
        add(value(site.value),obj)
    }
    for (const d of fn.definitions) {
        if (d.source === 'parameter') add(value(d.id),outside)
        if (d.alias) copy(value(d.alias),value(d.id),{action:'alias',block:d.block,instruction:d.instruction,value:d.id})
        for (const edge of d.inputs || [])
            copy(value(edge.value),value(d.id),{action:'phi',block:d.block,predecessor:edge.block,value:d.id})
    }
    for (const op of fn.trace) {
        const {target:t,builtin:b,take,give,reads,writes} = op
        if (op.results) {
            op.results.forEach((id,i)=>sink(value(id),op,i?'writeback':'return',{index:i}))
            continue
        }
        if (t === undefined) continue // 整数运算、控制流
        const arg = i=>value(take[i]), out = ()=>value(give[0])
        const read = i=>value(reads[i].value), write = i=>value(writes[i].value)
        const obj = heap.get(op.id)
        const step = action=>at(op,{action})
        function attach(src,action='member') {
            copy(src,obj.content,at(op,{action,container:obj.site.value}))
        }
        function boundary(reason) {
            take.forEach((id,i)=>sink(value(id),op,reason,{index:i}))
            for (const x of reads || []) sink(value(x.value),op,reason,{slot:x.slot})
            for (const id of give) add(value(id),outside)
            for (const x of writes || []) add(value(x.value),outside)
        }
        if (t >= 100) { boundary('direct_call'); continue }
        switch (t) {
        case 12: case 54:
            obj.fields = take.map(value)
            for (const x of obj.fields) attach(x)
            break
        case 65:
            for (const id of take) attach(value(id),'capture')
            break
        case 67:
            // 续绑复制旧捕获前缀，不保存旧闭包自身。
            project(arg(0),obj.content,op)
            for (const id of take.slice(1)) attach(value(id),'capture')
            break
        case 13: case 14: case 22: case 74: case 79: {
            // 写时分离可能复用原对象。旧内容不杀死，保留所有写入的并集。
            copy(read(0),write(0),step('update'))
            if (t === 79) break // 同键整数算术
            let base = read(0)
            if (t === 74) for (const index of take.slice(0,-2)) {
                const next = variable()
                project(base,next,op,constant(index))
                base = next
            }
            store(base,value(take.at(-1)),op)
            break
        }
        case 15: case 75: project(arg(0),out(),op,constant(take[1])); break
        case 16: case 76: project(arg(0),out(),op,machine(op,0)); break
        case 80: case 81:
            project(read(0),out(),op,t === 80 ? machine(op,1) : constant(reads[1].value))
            break
        case 47: project(read(0),write(1),op); break
        case 73:
            copy(read(0),write(0),step('iterate'))
            project(read(0),write(3),op)
            break
        case 53: {
            // 常量池只给交换表摘要。经一个中间值合并整段栈，避免猜测排列。
            const joined = variable()
            for (const id of take) copy(value(id),joined)
            for (const id of give) copy(joined,value(id),step('permutation'))
            break
        }
        case 23:
            switch (b) {
            case 5: case 9: case 26: case 219: case 237: break // 表示、拼接、编码、已填、比较
            case 8: case 14: case 16: case 20: case 28: case 87: case 93: case 100:
            case 218: case 289: break // 空容器或只含基本值，清空已绑定新槽值
            case 19: case 217: attach(arg(0)); break
            case 17: case 220: // 取值、取或还可能传回原缺省值
                project(arg(0),out(),op)
                copy(value(take.at(-1)),out(),step('default'))
                break
            case 221: case 222:
                project(arg(0),obj.content,op,b === 222 ? constant(take[1]) : undefined)
                break
            case 94: case 95: case 176: case 177:
                project(arg(0),obj.content,op)
                if (b === 177) project(arg(1),obj.content,op)
                if (b === 95) attach(arg(2))
                break
            case 175: {
                const row = variable()
                project(arg(0),row,op)
                project(row,obj.content,op)
                break
            }
            case 285: case 286: case 287: case 288: case 290: {
                copy(read(0),write(0),step('update'))
                if (b === 285) store(read(0),arg(2),op,true)
                else if (b === 290) {
                    const items = variable()
                    project(arg(1),items,op)
                    store(read(0),items,op)
                } else {
                    store(read(0),null,op,true)
                    project(read(0),obj.content,op)
                }
                break
            }
            default: boundary('builtin_effect')
            }
            break
        case 66: boundary('indirect_call'); break
        case 31: case 36: case 39: case 40: case 68: boundary('callback'); break
        // 进退帧、槽装卸及清槽已由值图把原值传给后继使用者。其余仅消费或产生基本值。
        case 0: case 1: case 2: case 3: case 4: case 5: case 6: case 7: case 8: case 9:
        case 10: case 11: case 17: case 18: case 19: case 20: case 21: case 24: case 25:
        case 26: case 29: case 30: case 32: case 33: case 34: case 35: case 37: case 38:
        case 42: case 43: case 48: case 49: case 50: case 51: case 52: case 61: case 62:
        case 63: case 69: case 70: case 71: case 72: case 78: case 98: break
        default: throw Error('函数 '+fn.id+' 指令 '+op.id+' 缺少运行库逃逸模型 '+t)
        }
    }

    for (const {v,fact} of queue) {
        // 新投影可在分发中添加边。已访问事实由 watch 回放，其余只随队列处理一次。
        fact.seen = true
        const n = v.listeners.length
        for (let i=0;i<n;i++) dispatch(v.listeners[i],fact)
    }
    for (const {base,src,op} of stores) if (!base.facts.size) sink(src,op,'unknown_store')

    // 先找越过边界的值，再沿内含关系向子对象传播。对象至多出队一次，可处理循环。
    const escaped = []
    function retain(fact,reason,sink,tail=[]) {
        if (++work > maxWork) throw budget
        const {obj,path} = fact
        if (obj === outside || obj.site.escape) return
        const via = path.concat(tail).slice(0,maxPath+1)
        obj.site.escape = {reason,sink,via}
        escaped.push(obj)
    }
    for (const {v,reason,sink} of sinks)
        for (const fact of v.facts.values()) retain(fact,reason,sink)
    for (const obj of escaped) {
        const {reason,sink,via} = obj.site.escape
        for (const fact of obj.content.facts.values()) retain(fact,reason,sink,via)
    }

    // 局部结论给出别名数和实际使用位置，优先展示读、写或装入另一容器的位置。
    const ops = new Map(fn.trace.map(op=>[op.id,op]))
    for (const [id,v] of values) {
        const uses = defs.get(id).uses
        const u = uses.find(u=>u.instruction && ![1,2,3,4,5,29].includes(ops.get(u.instruction).target))
        for (const obj of v.facts.keys()) {
            if (obj === outside || obj.site.escape) continue
            const local = obj.site.local ||= {values:0,uses:0}
            local.values++
            local.uses += uses.length
            if (!local.example && u) local.example = at(ops.get(u.instruction),{value:id})
        }
    }
}

function analyze(ir,{functionId}={}) {
    const functions = [], summary = {functions:0,sites:0,local:0,mayEscape:0,degradedFunctions:0}
    let i = 0
    const graph = valueFlow(ir,{functionId,onFunction(fn) {
        const raw = ir.functions[i++]
        if (fn.id !== raw.id) throw Error('值图与中间码函数顺序不符')
        if (functionId !== undefined && fn.id !== functionId) return
        const result = inspect(fn,raw)
        for (const site of result.sites) {
            summary.sites++
            if (site.escape) {
                summary.mayEscape++
                site.status = 'may_escape'
                if (site.escape.via?.length > maxPath) {
                    site.escape.via.length = maxPath
                    site.escape.truncated = true
                }
            } else {
                if (!site.local) throw Error('函数 '+fn.id+' 指令 '+site.instruction+' 缺少局部使用信息')
                summary.local++
                site.status = 'local'
            }
        }
        if (result.sites.some(s=>['unknown_slots','unknown_builtin','analysis_limit'].includes(s.escape?.reason)))
            summary.degradedFunctions++
        summary.functions++
        if (result.sites.length || functionId !== undefined) functions.push(result)
    }})
    return {schema:'qimo/escape/1',test:ir.test,valueFlowSHA256:graph.sha256,summary,functions}
}
module.exports = {analyze}
