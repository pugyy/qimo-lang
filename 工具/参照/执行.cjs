'use strict'

// 执行已经检查过的语法树。列表与结构采用不可变数组，赋值只替换路径上的各层。
// 名字的可变性属于局部槽，不属于值。保留一个数组引用即可保留此前取得的快照。
const { fail, limit, start } = require('./诊断.cjs')
const { receipt } = require('./检查.cjs')
const decimal = require('./定点.cjs')
const { Decimal } = decimal
const { element, dimension, numberText, readInteger, arithmetic, checked, order } = require('./数值.cjs')
const SKIPPED = Symbol('前提不满足的穷举候选')
const MAX_ITEMS = 1_000_000
const MAX_TEXT = 16 * 1024 * 1024
const frame = (cells = []) => ({ cells, original: null })

class Interpreter {
    constructor(code, options) {
        this.code = code
        this.options = options
        this.constants = new Map()
        this.steps = 0
        this.depth = 0
        this.tests = []
        this.output = []
        this.bytes = 0
    }
    charge(at, cost = 1) {
        this.steps += cost
        if (this.steps > this.options.maxSteps) limit(at, '执行步数')
    }
    ensureItems(at, count) {
        if (count > MAX_ITEMS) limit(at, '列表长度')
        this.charge(at, count)
    }
    textCost(at, length) {
        if (length > MAX_TEXT) limit(at, '文本长度')
        this.charge(at, Math.ceil(length / 16))
    }
    print(at, text) {
        this.bytes += Buffer.byteLength(text) + 1
        if (this.bytes > this.options.maxOutput) limit(at, '输出字节数')
        this.output.push(text + '\n')
    }
    display(at, value, type) {
        if (typeof value === 'string') return value
        if (typeof value === 'boolean') return value ? '真' : '假'
        if (typeof value === 'bigint' || typeof value === 'number') return numberText(value) + dimension(type)
        if (value instanceof Decimal) return value.text() + dimension(type)
        if (value === null) return '空'
        const record = this.code.records.get(type)
        const parts = []
        let size = 0
        this.charge(at, value.length)
        for (let i = 0; i < value.length; ++i) {
            const field = record?.params[i]
            const part = (field ? field.name + '=' : '') + this.display(at, value[i], field?.type || element(type))
            size += part.length + 1
            if (size > MAX_TEXT) limit(at, '文本长度')
            parts.push(part)
        }
        return record ? type + '（' + parts.join('，') + '）' : '[' + parts.join(' ') + ']'
    }
    equal(at, left, right) {
        if (left === right) return true
        if (left instanceof Decimal) return decimal.binary(at, '==', left, right)
        if (!Array.isArray(left) || left.length !== right.length) return false
        this.charge(at, left.length)
        for (let i = 0; i < left.length; ++i) {
            if (!this.equal(at, left[i], right[i])) return false
        }
        return true
    }
    index(at, target, index) {
        // 先在整数域内判界，不能先收窄为 32 位下标。
        if (index < 0n || index >= BigInt(target.length)) fail(at, 'E110', '下标越界')
        return Number(index)
    }
    range(at, low, high) {
        const n = high > low ? high - low : 0n
        if (n > BigInt(MAX_ITEMS)) limit(at, '范围长度')
        this.ensureItems(at, Number(n))
        return Array.from({ length: Number(n) }, (_, i) => low + BigInt(i))
    }
    value(e, env, at) {
        this.charge(at)
        switch (e.kind) {
            case 'number': case 'literal': return e.value
            case 'name':
                if (e.named) return { named: e.named }
                return e.constant ? this.constant(e.constant) : env.cells[e.slot]
            case 'lambda':
                // 捕获每个用到的外部槽在此刻的值。后续写回只有调用者的槽会改变。
                return { tree: e, values: e.captures.map(slot => env.cells[slot]) }
            case 'field': return e.enumValue ? e.name : this.value(e.object, env, at)[e.index]
            case 'index': {
                // 左值必须先取，哪怕下标表达式会通过另一次调用修改原来的根。
                let target = this.value(e.object, env, at)
                const index = this.value(e.index, env, at)
                if (typeof target === 'string') {
                    this.textCost(at, target.length)
                    target = Array.from(target)
                    if (index < 0n || index >= BigInt(target.length)) fail(at, null, '截取越界')
                }
                return target[this.index(at, target, index)]
            }
            case 'list': return e.items.map(item => this.value(item, env, at))
            case 'unary': {
                const x = this.value(e.expr, env, at)
                if (x instanceof Decimal) return decimal.binary(at, '-', 0n, x)
                if (e.op === '-') return checked(-x, at)
                if (e.op === '~') return ~x
                return !x
            }
            case 'binary': return this.binary(e, env, at)
            case 'call': return e.builtin ? this.builtin(e, env, at) : this.call(e, env, at)
            case 'match': return this.match(e, env, at)
            default: throw new Error('未处理的表达式 ' + e.kind)
        }
    }
    binary(e, env, at) {
        const a = this.value(e.left, env, at)
        const op = e.op
        if (op === '且') return a && this.value(e.right, env, at)
        if (op === '或') return a || this.value(e.right, env, at)
        const b = this.value(e.right, env, at)
        if (a instanceof Decimal || b instanceof Decimal) return decimal.binary(at, op, a, b)
        if (typeof a === 'bigint' || typeof a === 'number') return arithmetic(at, op, a, b)
        if (op === '==' || op === '!=') return this.equal(at, a, b) === (op === '==')
        this.textCost(at, a.length + b.length)
        if (op === '+') return a + b
        const sign = order(a, b)
        if (op === '<') return sign < 0
        if (op === '<=') return sign <= 0
        if (op === '>') return sign > 0
        return sign >= 0
    }
    builtin(e, env, at) {
        const args = e.args
        const arg = i => this.value(args[i].expr, env, at)
        switch (e.builtin) {
            case '原值':
                // 在保证真正执行到这里时才访问入口值，短路跳过的原值不会求值。
                return this.value(args[0].expr, frame(env.original), at)
            case '参数': return this.options.args
            case '等待': return this.collect(arg(0), at, true)
            case '排序': return this.sorted(arg(0), args.length === 2 ? arg(1) : null, at)
            case '成员': return this.code.enums.get(args[0].expr.name).values
            case '输出': {
                const values = args.map((a, i) => arg(i))
                let length = 0
                const fields = values.map((v, i) => {
                    const field = this.display(at, v, args[i].expr.type)
                    length += field.length + 1
                    if (length > this.options.maxOutput) limit(at, '输出字节数')
                    return field
                })
                this.print(at, fields.join(' '))
                return null
            }
            case '终止': fail(at, null, arg(0)); break
            case '成功': return { ok: true, value: arg(0) }
            case '失败': return { ok: false, value: arg(0) }
            case '追加': {
                const slot = args[0].expr.slot
                const extra = arg(1)
                const previous = env.cells[slot]
                this.ensureItems(at, previous.length + 1)
                const next = previous.slice()
                next.push(extra)
                env.cells[slot] = next
                return null
            }
            case '范围': return this.range(at, arg(0), arg(1))
            case '整除': return arithmetic(at, '整除', arg(0), arg(1))
            case '长度': {
                const v = arg(0)
                if (Array.isArray(v)) return BigInt(v.length)
                this.textCost(at, v.length)
                return BigInt(Array.from(v).length)
            }
            case '数量': return arg(0)
            case '定点': case '约乘': case '约除': case '定点文本': case '舍入': case '分摊':
            case '试定点': case '按刻度': case '试刻度': {
                if (e.decimal) return e.decimal
                const values = args.map((a, i) => arg(i))
                if (e.builtin === '分摊') this.charge(at, values[1].length)
                if (e.builtin === '试定点') this.textCost(at, values[0].length)
                return decimal.apply(at, e.builtin, values)
            }
            case '文本': return this.display(at, arg(0), args[0].expr.type)
            case '拼接': {
                const values = arg(0), separator = arg(1)
                let length = Math.max(0, values.length - 1) * separator.length
                for (const v of values) length += v.length
                this.charge(at, values.length)
                this.textCost(at, length)
                return values.join(separator)
            }
            case '包含': case '开头': case '结尾': {
                const text = arg(0), part = arg(1)
                this.textCost(at, text.length)
                if (e.builtin === '包含') return text.includes(part)
                if (e.builtin === '开头') return text.startsWith(part)
                return text.endsWith(part)
            }
            case '整数': case '试整数': case '是整数': {
                const text = arg(0)
                if (text instanceof Decimal) return decimal.convert(text)
                this.textCost(at, text.length)
                const value = readInteger(text)
                if (e.builtin === '是整数') return value !== null
                if (e.builtin === '试整数') return { ok: value !== null, value: value ?? '整数格式错误' }
                if (value === null) fail(at, null, '整数格式错误')
                return value
            }
            default: throw new Error('未处理的内置调用 ' + e.builtin)
        }
    }
    callback(fn, args, at) {
        if (fn.named) return this.invoke(this.code.routines.get(fn.named), args, at, false)
        const { tree, values } = fn
        const local = frame()
        for (const [i, slot] of tree.captures.entries()) local.cells[slot] = values[i]
        for (const [i, p] of tree.params.entries()) local.cells[p.slot] = args[i]
        return this.value(tree.expr, local, tree)
    }
    sorted(values, compare, at) {
        // 自底向上的稳定归并。只在右项严格先于左项时取右项，相等项始终先取左边。
        const n = values.length
        this.charge(at, n)
        let from = values.slice(), to = new Array(n)
        const before = (a, b) => {
            if (compare) return this.callback(compare, [a, b], at)
            if (a instanceof Decimal) return decimal.binary(at, '<', a, b)
            return typeof a === 'string' ? order(a, b) < 0 : a < b
        }
        for (let width = 1; width < n; width *= 2) {
            this.charge(at, n)
            for (let start = 0; start < n; start += width * 2) {
                const middle = Math.min(start + width, n), end = Math.min(middle + width, n)
                let i = start, j = middle
                for (let k = start; k < end; ++k) {
                    if (j < end && (i >= middle || before(from[j], from[i]))) to[k] = from[j++]
                    else to[k] = from[i++]
                }
            }
            const old = from
            from = to
            to = old
        }
        return from
    }
    arguments(e, caller, at) {
        const cells = new Array(e.args.length)
        // 普通实参按源码顺序执行，并存到各自的形参位置。可变位置已经在检查阶段确定，
        // 但其它实参可能改写它们，故统一延至第二遍取值。
        for (const arg of e.args) if (!arg.mutable) cells[arg.index] = this.value(arg.expr, caller, at)
        for (const arg of e.args) if (arg.mutable) cells[arg.index] = caller.cells[arg.expr.slot]
        return cells
    }
    call(e, caller, at) {
        const target = e.indirect === undefined ? null : caller.cells[e.indirect]
        const cells = this.arguments(e, caller, at)
        if (target) return this.callback(target, cells, at)
        if (e.record) return cells
        const answer = this.invoke(this.code.routines.get(e.name), cells, at, false)
        // 只有全部适用的返回保证均通过，才把各形参槽一起交还调用者。
        for (const arg of e.args) if (arg.mutable) caller.cells[arg.expr.slot] = cells[arg.index]
        return answer
    }
    invoke(fn, cells, at, trial) {
        this.charge(at)
        if (++this.depth > 128) limit(at, '调用深度')
        const env = frame(cells)
        for (const c of fn.conditions) {
            if (c.kind !== 'requires' || this.value(c.expr, env, c)) continue
            if (!trial) fail(c, 'E301', fn.name + ' 未满足要求')
            --this.depth
            return SKIPPED
        }
        if (fn.restore || fn.conditions.length) env.original = cells.slice()
        const exit = this.block(fn.body, env)
        const result = exit ? exit.value : null
        const failed = receipt(fn.result) && !result.ok
        cells[fn.resultSlot] = receipt(fn.result) ? result.value : result
        if (failed && fn.restore) {
            for (const [i, p] of fn.params.entries()) if (p.mutable) cells[i] = env.original[i]
        }
        const selected = failed ? 'onFailure' : 'ensures'
        for (const c of fn.conditions) {
            if (c.kind !== selected || this.value(c.expr, env, c)) continue
            if (!failed && this.options.mode === 'test') {
                const params = fn.params.map((p, i) => this.display(c, cells[i], p.type))
                const type = receipt(fn.result) ? element(fn.result) : fn.result
                this.print(c, ['反例 ', fn.name, ...params, '结果', this.display(c, cells[fn.resultSlot], type)].join(' '))
            }
            fail(c, 'E301', fn.name + (failed ? ' 未满足保证 失败时' : ' 未满足保证'))
        }
        --this.depth
        return result
    }

    match(item, env, at) {
        const input = this.value(item.expr, env, at)
        const tag = receipt(item.expr.type) ? input.ok ? '成功' : '失败'
            : typeof input === 'boolean' ? input ? '真' : '假' : input
        for (const branch of item.branches) {
            if (!branch.patterns.some(pattern => pattern.name === tag)) continue
            if (branch.slot !== undefined) env.cells[branch.slot] = input.value
            return item.asValue ? this.value(branch.body, env, at) : this.block(branch.body, env)
        }
        throw new Error('分辨遗漏分支 ' + tag)
    }
    assign(item, env) {
        // 下标只求一次。先存下标，再求右式，最后从此刻的根重建路径。
        const keys = item.path.map(step => step.kind === 'field' ? step.index : this.value(step.index, env, item))
        let next = this.value(item.expr, env, item)
        let old = env.cells[item.slot]
        const containers = []
        for (let i = 0; i < keys.length; ++i) {
            if (typeof keys[i] === 'bigint') keys[i] = this.index(item, old, keys[i])
            containers.push(old)
            old = old[keys[i]]
        }
        for (let i = keys.length - 1; i >= 0; --i) {
            this.charge(item, containers[i].length)
            const updated = containers[i].slice()
            updated[keys[i]] = next
            next = updated
        }
        env.cells[item.slot] = next
    }
    loop(item, env) {
        // 在进入循环前固定序列。循环内给原变量赋值不会改变尚未遍历的部分。
        const values = item.kind === 'for' ? this.value(item.expr, env, item) : null
        for (let i = 0; values ? i < values.length : this.value(item.expr, env, item); ++i) {
            this.charge(item)
            if (values) {
                if (item.slots.length === 2) env.cells[item.slots[0]] = BigInt(i)
                env.cells[item.slots.at(-1)] = values[i]
            }
            const signal = this.block(item.body, env)
            if (!signal) continue
            if (signal.kind === 'return') return signal
            if (signal.level > 1) return { ...signal, level: signal.level - 1 }
            if (signal.action === '跳出') break
        }
        return null
    }
    collect(task, at, observed) {
        if (!task.ready) {
            task.value = this.invoke(task.fn, task.args, at, false)
            task.ready = true
            task.args = null
        }
        if (observed) task.observed = true
        if (!task.observed && receipt(task.fn.result) && !task.value.ok) {
            fail(at, 'E302', '未接收的子任务失败回执  ' + task.value.value)
        }
        return task.value
    }
    group(s, env) {
        // 随行目标规定的串行语义。离组收取发生在返回、继续、跳出向外传播之前。
        const outer = env.tasks
        env.tasks = []
        const signal = this.block(s.body, env)
        for (const task of env.tasks) this.collect(task, s.body.at(-1) || s, false)
        env.tasks = outer
        return signal
    }
    block(items, env) {
        for (const s of items) {
            this.charge(s)
            let signal = null
            switch (s.kind) {
                case 'group': signal = this.group(s, env); break
                case 'spawn': {
                    if (env.tasks.length >= 4096) limit(s, '单组发起次数')
                    const fn = this.code.routines.get(s.expr.name)
                    const args = this.arguments(s.expr, env, s)
                    const task = { fn, args, ready: false, observed: false }
                    env.cells[s.slot] = task
                    env.tasks.push(task)
                    break
                }
                case 'let': env.cells[s.slot] = s.promoted ? this.constant(s.name) : this.value(s.expr, env, s); break
                case 'set': this.assign(s, env); break
                case 'callStmt': this.value(s.expr, env, s); break
                case 'assert':
                    if (!this.value(s.expr, env, s)) fail(s, 'E110', '断言失败')
                    break
                case 'when':
                    signal = this.block(this.value(s.expr, env, s) ? s.yes : s.no, env)
                    break
                case 'match': signal = this.match(s, env, s); break
                case 'while': case 'for': signal = this.loop(s, env); break
                case 'return': return { kind: 'return', value: this.value(s.expr, env, s) }
                case 'jump': return s
                case 'receive': {
                    const receipt = this.value(s.expr, env, s)
                    if (receipt.ok) env.cells[s.slot] = receipt.value
                    else if (s.handler) {
                        env.cells[s.handler.slot] = receipt.value
                        signal = this.block(s.handler.body, env)
                    } else {
                        // 传播的是失败值，不是中止。外层 invoke 仍执行还原和失败保证。
                        return { kind: 'return', value: receipt }
                    }
                    break
                }
                default: throw new Error('未处理的语句 ' + s.kind)
            }
            if (signal) return signal
        }
        return null
    }
    cases(spec) {
        const env = frame()
        const fn = this.code.routines.get(spec.name)
        const domains = spec.domains.map(d => d.kind === 'list' ? this.value(d, env, spec) :
            this.range(spec, ...d.args.map(a => this.value(a.expr, env, spec))))
        const count = domains.reduce((n, values) => n * values.length, 1)
        if (!Number.isSafeInteger(count) || count > MAX_ITEMS) limit(spec, '穷举候选数')
        let accepted = 0
        for (let n = 0; n < count; ++n) {
            let offset = n
            const values = new Array(domains.length)
            for (let i = domains.length - 1; i >= 0; --i) {
                values[i] = domains[i][offset % domains[i].length]
                offset = Math.floor(offset / domains[i].length)
            }
            if (this.invoke(fn, values, spec, true) !== SKIPPED) ++accepted
        }
        if (!accepted) fail(spec, 'E301', spec.name + ' 没有满足要求的输入')
        this.print(spec, '穷举通过 ' + spec.name + ' ' + accepted + ' 组，候选 ' + count)
    }
    constant(name) {
        if (!this.constants.has(name)) {
            const c = this.code.constants.get(name)
            this.constants.set(name, this.value(c.expr, frame(), c.kind === 'constant' ? c.expr : c))
        }
        return this.constants.get(name)
    }
    execute() {
        for (const [name, c] of this.code.constants) if (!c.promoted) this.constant(name)
        if (this.options.mode === 'main') {
            this.block(this.code.main, frame())
            return
        }
        if (!this.code.tests.length) fail(start, 'E301', '没有显式测试块或穷举声明')
        for (const spec of this.code.tests) {
            const test = { name: spec.name, ok: false }
            this.tests.push(test)
            if (spec.kind === 'test') {
                this.block(spec.body, frame())
                this.print(spec, '通过  ' + spec.name)
            } else this.cases(spec)
            test.ok = true
        }
        this.print(this.code.tests.at(-1), '测试完成')
    }
}
module.exports = { Interpreter }
