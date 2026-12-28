'use strict'
const {createHash} = require('node:crypto')

// 与内核/权限.qm 的实际号一致。约束中的符号引用也要连到原函数。
function signature(label) {
    if (label >= 9000000) return 23
    if (label === 8000021) return 21
    if (label >= 5000000) return label-5000000
    if (label >= 4000000) return label-4000000
    return label
}
function need(value, where, msg) {
    if (!value) throw Error(where + ' ' + msg)
}

// 按内核/网汇.qm 的接口顺序核对生产者。签名包含槽号，所以跳过中间槽、
// 用数字冒充常量地址、把闭包地址直接交给任务回调等都会被拒绝。
// 专用寄存器指令没有常规段签名，不出现在优化前的符号报告里。
const forms = new Map()
function allow(targets, ...shapes) {
    for (const t of targets) forms.set(t, shapes)
}
allow([0,2,5,10,15,17,20,24,25,35,37,63,68,75,98], '')
allow([1], 'arg0.u32 arg1.u32 const2', 'arg0.u32 arg1.u32 arg2.zero')
allow([3,4,7,12,13,14,16,19,21,22,26,29,30,33,38,43,47,48,49,
    61,62,66,67,69,72,73,76,78], 'arg0.u32')
allow([6,50], 'arg0.i64')
allow([8,9,11,18,32,34,41,42,51,52,53,64], 'const0')
allow([23,70,71,74,79,80,81], 'arg0.u32 arg1.u32')
allow([31,40], 'symbol')
allow([36,39], 'symbol arg1.u32', 'arg0.zero arg1.u32')
allow([54], 'arg0.u32 const1')
allow([65], 'symbol arg1.u32 arg2.u32', 'closure arg1.u32 arg2.u32')
const predicates = new Set([10,47,48,73,78])
const slotCalls = new Set([3,4,13,14,22,29,30,47,48,49,70,71,73,74,78,79,80,81])

// 槽范围与内核/本机/字节.qm 的槽统计及对象.qm 的清槽保持一致。
// 普通槽自首向后，分辨绑定从 8192 起自尾向前，二者不能交叠。
function checkSlot(frame, target, first, count, where) {
    need(frame,where,'局部槽未进入帧')
    const width = target === 71 ? count : target === 47 ? 3 :
        target === 48 || target === 49 ? 2 : target === 73 || target === 78 ? 5 : 1
    need(width > 0, where, '清理范围不能为空')
    if (first >= 8192) {
        need(first+width <= 8704, where, '分辨绑定槽超限')
        frame.scratch = Math.max(frame.scratch,first-8192+width)
    } else {
        need(first+width <= 4096, where, '局部槽超限')
        frame.locals = Math.max(frame.locals,first+width)
    }
    need(frame.locals+frame.scratch <= frame.capacity, where, '局部槽或清理范围越过帧边界')
}
function checkName(fn, constant, where) {
    const name = Buffer.from(fn.name+'\0','utf8')
    need(fn.name && !fn.name.includes('\0') && name.toString('utf8') === fn.name+'\0' &&
        constant.bytes === name.length && constant.sha256 === createHash('sha256').update(name).digest('hex'),
        where, '帧名与常量摘要不符')
}

function verifyCalls(ir) {
    const {entry,closureStart} = ir
    need(Number.isSafeInteger(closureStart) && closureStart > entry && closureStart <= 10000000,
        '函数表','无效的闭包起始编号')
    const functions = new Map(ir.functions.map(f=>[f.id,{calls:new Set()}]))
    let nextClosure = closureStart
    const bindings = []
    for (const fn of ir.functions) {
        const scope = functions.get(fn.id)
        const name = '函数 '+fn.id
        const ins = fn.blocks.flatMap(b=>b.instructions)
        const before = [], after = []
        let frame
        function reference(dest, where, expected) {
            need(functions.has(dest), where, '引用了不存在的函数 '+dest)
            scope.calls.add(dest)
            if (expected !== undefined) bindings.push({dest,where,expected})
        }
        for (const block of fn.blocks) {
            before.push(frame)
            const code = block.instructions
            for (const [k,op] of code.entries()) {
                const where = name+' 块 '+block.id+' 指令 '+op.id
                const prev = code[k-1], next = code[k+1]
                if (op.op === 'if_zero' || op.op === 'switch') {
                    const t = Number(prev.value)
                    need(op.op === 'if_zero' ? predicates.has(t) : t === 52, where, '判别值来自错误的调用')
                    if (op.op === 'switch') need(block.successors.every(j=>j>block.id),where,'分辨表必须向前跳转')
                }
                if (op.op === 'return') need(fn.id !== entry && prev?.op === 'call' &&
                    (prev.value === '2' || prev.value === '72'), where, '返回前必须退出函数帧')
                if (op.op !== 'call') continue
                const label = Number(op.value), t = signature(label)
                const args = op.inputs.slice(1).map(id=>ins[id-1])
                const [a,b,c] = args.map(x=>Number(x.value))
                if (t >= 100) {
                    need(t > entry && t < closureStart && !args.length,where,'直接调用必须指向普通函数')
                    reference(t,where)
                    continue
                }
                need(label === t || label === 8000021 || label >= 9000000,where,'运行库标号不能带函数修饰')
                need(forms.get(t)?.includes(args.map(x=>x.op).join(' ')),where,'实参不符合运行库签名')
                if (t === 1) {
                    need(a <= 4096 && a <= b && b <= 4608, where, '形参数量或帧大小无效')
                    if (args[2].op === 'const2') {
                        need(!frame && block.id === 0 && (fn.id !== entry || a === 0), where, '函数帧重复或位置无效')
                        checkName(fn,ir.constants[c],where)
                        scope.params = a
                    } else need(frame && a === 2 && (b === 2 || b === 3),where,'归并或改写临时帧无效')
                    frame = {parent:frame,locals:a,scratch:0,capacity:b}
                }
                if (t === 2 || t === 72) {
                    need(frame,where,'尚未进入函数帧')
                    // 归并和改写在一段连续的代码中临时换帧。函数本身的多个
                    // 返回点共享同一个词法帧，检查下一个分支时仍要保留它。
                    if (frame.parent) {
                        need(t === 2 && next?.op !== 'return',where,'临时帧退栈无效')
                        frame = frame.parent
                    } else {
                        need(fn.id !== entry && next?.op === 'return',where,'退帧后必须返回')
                        if (t === 72) need(a > 0 && a <= Math.min(scope.params,90),where,'可变形参数量无效')
                    }
                }
                if (slotCalls.has(t)) checkSlot(frame,t,a,b,where)
                if (t === 81) checkSlot(frame,t,b,1,where)
                if (t === 7) need(a <= 1,where,'布尔值无效')
                if (t === 23) need(label === 9000000+a,where,'内置调用编号与实参不符')
                if (t === 24) need(fn.id === entry && frame && !frame.parent,where,'只有入口帧可以退出')
                if (t === 25 || t === 26) need(fn.id === entry && !frame,where,'启动和权限闸必须在入口帧前')
                if (t === 36) need(b < 16384 && (args[0].op !== 'arg0.zero' || b < 8192 && b%4096 <= 31),
                    where,'任务参数或模式无效')
                if (t === 39) need(b <= 7 && (b !== 5 && b !== 6 || args[0].op === 'symbol'),where,'批处理模式无效')
                if (t === 65) need(b <= c && c <= 31,where,'绑定或捕获数量无效')
                if (t === 66 || t === 67) need(a <= 31,where,'函数值参数过多')
                if (args[0]?.op === 'symbol') {
                    const dest = signature(a)
                    need(dest < closureStart,where,'具名符号不能引用闭包')
                    const count = t === 31 ? 2 : t === 40 ? 3 : t === 36 ? b%4096 : t === 39 ? (b === 7 ? 2 : 1) : c
                    reference(dest,where,count)
                }
                if (args[0]?.op === 'closure') {
                    need(a === nextClosure && a > fn.id,where,'闭包编号不连续、重复或指向外层函数')
                    nextClosure++
                    reference(a,where,c)
                }
            }
            after.push(frame)
        }
        need(frame && !frame.parent,name,'缺少函数帧或临时帧未关闭')
        for (const block of fn.blocks) for (const j of block.successors)
            need(after[block.id] === before[j],name,'分支跨越帧边界')
        if (fn.id === entry) need(ins.at(-1).op === 'call' && ins.at(-1).value === '24',name,'入口缺少退出调用')
    }
    for (const {dest,expected,where} of bindings)
        need(functions.get(dest).params === expected,where,'回调参数总数与目标帧不符')
    // 与前端的可达集一样，收集整段中的引用，包括不可达块中的符号。
    // 仅有自递归或互相递归的孤立子图没有从入口出发的调用路径。
    const reachable = new Set([entry])
    for (const id of reachable) for (const dest of functions.get(id).calls) reachable.add(dest)
    for (const id of functions.keys()) need(reachable.has(id),'函数表','入口不可达的函数 '+id)
}
module.exports = {signature,verifyCalls}
