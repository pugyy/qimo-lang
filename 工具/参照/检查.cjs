'use strict'

// 静态检查与求值分离。每个局部名字绑定到当前调用的一格，块内重名不改变外层绑定。
// 此阶段遍历所有分支，包括主入口未选中的测试以及短路表达式的右侧。
const { fail, unsupported, limit, start } = require('./诊断.cjs')
const { real, fixed, fixedType, numeric, element, dimension, quantity, combine, literal } = require('./数值.cjs')
const decimal = require('./定点.cjs')
const primitive = new Set(['整数', '小数', '定点', '文本', '布尔', '空'])
const list = type => type.startsWith('列表[')
const receipt = type => type.startsWith('回执[')
const comparison = new Set(['<', '<=', '>', '>=', '==', '!='])
const bad = (at, message) => fail(at, 'E107', message)
function expect(at, actual, expected) {
    if (expected && actual !== expected) bad(at, '需要 ' + expected + '，收到 ' + actual)
    return actual
}
function ordinary(at, type) {
    if (receipt(type)) fail(at, 'E302', '请先用 接 处理回执')
    if (type === '任务组' || type.startsWith('任务[')) fail(at, 'E302', '任务及任务组句柄不能当普通数据使用')
    if (type.startsWith('函数值[')) unsupported(at, '在普通数据中嵌入函数值')
    if (type === '空' || type === '列表[]') bad(at, '需要具体类型，空容器请写明元素类型')
    return type
}

class Scope {
    constructor(parent, fn = null, phase = 'body') {
        this.parent = parent
        this.fn = parent ? parent.fn : fn
        this.phase = parent ? parent.phase : phase
        this.slots = parent ? parent.slots : { next: 0 }
        this.loops = parent ? parent.loops : 0
        this.group = parent?.group
        this.effects = parent?.effects || fn || { calls: new Set() }
        this.capture = parent?.capture
        this.names = new Map()
    }
    get pure() { return this.phase !== 'body' || (this.fn && !this.fn.operation) }
    define(at, name, type, mutable = false) {
        if (this.names.has(name)) fail(at, 'E100', '在同一作用域重复声明 ' + name)
        const slot = this.slots.next++
        this.names.set(name, { type, mutable, slot })
        return slot
    }
    lookup(name) {
        for (let scope = this; scope; scope = scope.parent) {
            const binding = scope.names.get(name)
            if (!binding) continue
            for (let c = this.capture; c && binding.slot < c.begin; c = c.parent) c.used.add(binding.slot)
            return binding
        }
    }
}

class Checker {
    constructor() {
        this.units = new Set()
        this.records = new Map()
        this.enums = new Map()
        this.routines = new Map()
        this.constants = new Map()
        this.contractEdges = []
        this.tests = []
        this.main = []
        this.permissions = new Map()
        this.depth = 0
    }
    type(raw, at) {
        if (primitive.has(raw) || this.units.has(raw) || this.records.has(raw) || this.enums.has(raw)) return raw
        if (list(raw) || receipt(raw) || raw.startsWith('小数[') || raw.startsWith('定点[')) {
            const inner = this.type(element(raw), at)
            ordinary(at, inner)
            if (real(raw) || fixed(raw)) {
                if (!numeric(inner, this.units) || !dimension(inner) || element(raw).includes('[')) bad(at, '需要明确的单位')
                return fixed(raw) ? fixedType(dimension(inner)) : quantity(dimension(inner), true)
            }
            return (list(raw) ? '列表[' : '回执[') + inner + ']'
        }
        if (/[*\/]/u.test(raw)) {
            const tokens = raw.split(/([*\/])/u)
            let unit = ''
            for (let i = 0; i < tokens.length; i += 2) {
                if (!this.units.has(tokens[i])) bad(at, '未声明的单位 ' + tokens[i])
                unit = combine(unit, tokens[i], tokens[i - 1] === '/', at)
            }
            return quantity(unit, raw.includes('/'))
        }
        unsupported(at, '类型 ' + raw)
    }
    signatures(items) {
        const names = new Set([...primitive, '回执', '列表', '字典', '定点', '可选'])
        const targets = { unit: this.units, record: this.records, enum: this.enums, routine: this.routines }
        for (const item of items) {
            if (!Object.hasOwn(targets, item.kind)) continue
            if (names.has(item.name)) fail(item, 'E204', '声明重名 ' + item.name)
            names.add(item.name)
            if (item.kind === 'unit') this.units.add(item.name)
            else targets[item.kind].set(item.name, item)
            if (item.kind === 'enum' && (!item.values.length || new Set(item.values).size !== item.values.length)) {
                fail(item, 'E204', '枚举成员为空或重名')
            }
        }
        for (const fn of [...this.routines.values(), ...this.records.values()]) {
            if (fn.params.length > 90) limit(fn, '参数或字段数量上限')
            fn.index = new Map()
            for (const [i, param] of fn.params.entries()) {
                if (fn.index.has(param.name)) fail(param, 'E100', '参数或字段重名 ' + param.name)
                if (param.mutable && !fn.operation) fail(param, 'E115', '仅操作可以声明可变形参')
                param.type = ordinary(param, this.type(param.type, param))
                fn.index.set(param.name, i)
            }
            if (fn.kind === 'routine') {
                fn.result = this.type(fn.result, fn)
                fn.calls = new Set()
                if (fn.needs && !fn.operation) fail(fn, 'E304', '函数不能声明外部效果')
                if (fn.restore && !(fn.operation && receipt(fn.result) && fn.params.some(p => p.mutable))) {
                    fail(fn.restore, 'E115', '失败还原 需要带可变参数且返回回执的操作')
                }
            }
        }
        // 直接字段必须有穷。列表等容器本身可以为空，打断这个依赖关系。
        const seen = new Set(), active = new Set()
        const visit = record => {
            if (active.has(record)) fail(record, 'E204', '结构字段无限递归')
            if (seen.has(record)) return
            active.add(record)
            for (const p of record.params) if (this.records.has(p.type)) visit(this.records.get(p.type))
            active.delete(record)
            seen.add(record)
        }
        for (const record of this.records.values()) visit(record)
    }
    constantShape(expr) {
        switch (expr.kind) {
            case 'literal': case 'number': return true
            case 'name': return this.constants.has(expr.name)
            case 'field': return expr.object.kind === 'name' && this.enums.has(expr.object.name)
            case 'unary': return expr.op === '-' && this.constantShape(expr.expr)
            case 'call': return expr.name === '定点' && expr.args.length === 1 && this.constantShape(expr.args[0].expr)
            case 'binary': return ['+', '-', '*', '%', '&', '|', '^'].includes(expr.op) &&
                this.constantShape(expr.left) && this.constantShape(expr.right)
            default: return false
        }
    }
    check(tree) {
        this.signatures(tree.items)
        const tests = new Set()
        for (const item of tree.items) {
            if (item.kind === 'permissions') {
                if (this.permissions.has(item.test)) fail(item, 'E304', '权限声明重复')
                this.permissions.set(item.test, item)
            } else if (item.kind === 'constant' || (item.kind === 'let' && !item.mutable && this.constantShape(item.expr))) {
                const prior = this.constants.get(item.name)
                if (prior) fail(prior.kind === 'constant' ? item : item.id, 'E100', '常量或绑定重名 ' + item.name)
                if (!this.constantShape(item.expr)) {
                    if (item.expr.kind === 'binary' || item.expr.kind === 'list') bad(item.expr, '常量需要字面量或允许的常量运算')
                    unsupported(item, '非常量初值')
                }
                const specified = item.annotation && this.type(item.annotation, item)
                const phase = item.kind === 'constant' ? 'declared' : 'constant'
                item.type = ordinary(item, this.expression(item.expr, new Scope(null, null, phase), specified, item.assignAt))
                this.constants.set(item.name, item)
                // 入口令可以向函数和测试提供常量，但入口自身仍须按源序计算初值。
                if (item.kind === 'let') {
                    item.promoted = true
                    this.main.push(item)
                }
            } else if (item.kind === 'test' || item.kind === 'cases') {
                if (item.kind === 'test') {
                    if (tests.has(item.name)) fail(item, 'E100', '测试重名 ' + item.name)
                    tests.add(item.name)
                }
                this.tests.push(item)
            } else if (!['unit', 'record', 'enum', 'routine'].includes(item.kind)) this.main.push(item)
        }
        for (const fn of this.routines.values()) this.routine(fn)
        const main = new Scope()
        this.block(this.main, main)
        const testEntries = []
        for (const spec of this.tests) {
            if (spec.kind === 'test') {
                const scope = new Scope()
                this.block(spec.body, scope)
                testEntries.push(scope.effects)
            }
            else this.cases(spec)
        }
        // 只实现终端这一种可观察能力。即使在未执行的分支中也沿调用链检查。
        const usesTerminal = root => {
            const seen = new Set(), pending = [root]
            while (pending.length) {
                const fn = pending.pop()
                if (seen.has(fn)) continue
                seen.add(fn)
                if (fn.terminal) return true
                for (const c of fn.calls) pending.push(c)
            }
            return false
        }
        for (const fn of this.routines.values()) {
            if (fn.needs?.length === 0 && usesTerminal(fn)) fail(fn.needsAt, 'E304', '操作 ' + fn.name + ' 未声明权限「终端」')
        }
        if (this.permissions.get(false)?.names.length === 0 && usesTerminal(main.effects)) fail(start, 'E304', '入口 未声明权限「终端」')
        if (this.permissions.get(true)?.names.length === 0 && testEntries.some(usesTerminal)) fail(start, 'E304', '测试 未声明权限「终端」')
        // 直接或经多个辅助函数绕回本契约均不应引起无限核对。
        for (const [owner, callee, at] of this.contractEdges) {
            const pending = [callee], seen = new Set()
            while (pending.length) {
                const next = pending.pop()
                if (owner === next) fail(at, 'E301', '契约不能递归调用自身')
                if (seen.has(next)) continue
                seen.add(next)
                for (const called of next.calls) pending.push(called)
            }
        }
        return this
    }
    routine(fn) {
        // 入口和保证只看形参。函数体内的普通局部值使用另外的词法作用域。
        const scope = new Scope(null, fn)
        for (const p of fn.params) scope.define(p, p.name, p.type, p.mutable)
        fn.resultSlot = scope.slots.next++
        for (const condition of fn.conditions) {
            const env = new Scope(scope)
            env.phase = condition.kind
            if (condition.kind === 'onFailure' && !receipt(fn.result)) fail(condition.failureAt, 'E301', '保证 失败时 需要回执返回类型')
            this.expression(condition.expr, env, '布尔')
        }
        const exits = this.block(fn.body, scope)
        if (!exits && fn.result !== '空') bad(fn.id, '有分支未返回 ' + fn.result)
    }
    cases(spec) {
        const fn = this.routines.get(spec.name)
        if (!fn || fn.operation || fn.params.length !== spec.domains.length) unsupported(spec, '此穷举签名')
        const scope = new Scope(null, null, 'constant')
        for (const [i, domain] of spec.domains.entries()) {
            const type = fn.params[i].type
            if (domain.kind === 'list') this.expression(domain, scope, '列表[' + type + ']')
            else if (domain.kind === 'call' && domain.name === '范围' && domain.args.length === 2 &&
                domain.args.every(a => !a.label && !a.mutable) && numeric(type, this.units) && !real(type) && !fixed(type)) {
                for (const arg of domain.args) this.expression(arg.expr, scope, type)
            } else unsupported(domain, '该穷举输入域')
        }
    }
    block(items, scope) {
        let exits = false
        for (const item of items) if (this.statement(item, scope)) exits = true
        return exits
    }
    statement(item, scope) {
        const e = item.expr
        switch (item.kind) {
            case 'let': {
                const type = item.annotation && this.type(item.annotation, item)
                if (!item.promoted) {
                    if (e.kind === 'call' && e.name === '失败' && !type) fail(item.assignAt, 'E302', '请用 接 处理回执')
                    item.type = this.expression(e, scope, type, item.assignAt)
                    if (item.mutable || !e.signature) ordinary(item.assignAt, item.type)
                }
                item.slot = scope.define(item.id, item.name, item.type, item.mutable)
                if (e.signature) scope.names.get(item.name).signature = e.signature
                break
            }
            case 'group': {
                if (scope.pure) fail(item, 'E302', '任务组需要操作和具名作用域')
                const nested = new Scope(scope)
                nested.group = item
                nested.define(item, item.name, '任务组')
                return this.block(item.body, nested)
            }
            case 'spawn': {
                if (!scope.group) fail(item, 'E302', '发起需要在任务组中调用具名函数')
                const fn = this.routines.get(e.name)
                if (!fn || fn.operation) unsupported(item, '非具名纯函数的任务')
                const result = this.expression(e, scope)
                if (e.indirect !== undefined) unsupported(item, '间接任务')
                item.slot = scope.define(item, item.name, '任务[' + result + ']')
                break
            }
            case 'set': {
                let current = item.target
                const path = []
                while (current.kind === 'field' || current.kind === 'index') {
                    path.push(current)
                    current = current.object
                }
                if (current.kind !== 'name' || !scope.lookup(current.name)?.mutable) bad(item, '变量只读或未定义')
                const expected = this.expression(item.target, scope)
                if (path.some(step => step.object.type === '文本')) bad(item, '不能按下标覆写文本')
                item.slot = current.slot
                item.path = path.reverse()
                this.expression(e, scope, expected)
                break
            }
            case 'callStmt':
                if (receipt(this.expression(e, scope))) fail(item, 'E302', '不能忽略回执，请使用 接 或直接返回')
                return e.builtin === '终止'
            case 'return':
                if (!scope.fn) unsupported(item, '入口返回')
                this.expression(e, scope, scope.fn.result)
                return true
            case 'assert':
                this.expression(e, scope, '布尔')
                break
            case 'receive': {
                const type = this.expression(e, scope)
                if (!receipt(type)) fail(item, 'E302', '接 需要回执')
                const h = item.handler
                if (h) {
                    const child = new Scope(scope)
                    h.slot = child.define(item, h.name, '文本')
                    if (!this.block(h.body, child)) fail(h, 'E302', '失败分支必须明确离开当前路径')
                } else if (!scope.fn || !receipt(scope.fn.result)) fail(item.end, 'E302', '接 需要 否则 分支或回执返回类型')
                item.slot = scope.define(item, item.name, element(type))
                break
            }
            case 'when': {
                this.expression(e, scope, '布尔')
                const yes = this.block(item.yes, new Scope(scope))
                const no = this.block(item.no, new Scope(scope))
                return yes && no
            }
            case 'for': case 'while': {
                const loop = new Scope(scope)
                ++loop.loops
                if (item.kind === 'while') this.expression(e, scope, '布尔')
                else {
                    const t = this.expression(e, scope)
                    if (!list(t) || t === '列表[]') unsupported(item, '遍历非具体列表')
                    item.slots = item.names.map((name, i) => loop.define(item, name, i + 1 === item.names.length ? element(t) : '整数'))
                }
                this.block(item.body, loop)
                break
            }
            case 'jump':
                if (item.level > scope.loops) fail(item, 'E100', '跳转超出循环')
                return true
            case 'match': return this.match(item, scope)
            default: throw new Error('未知语句节点 ' + item.kind)
        }
        return false
    }

    match(item, scope, expected) {
        const type = this.expression(item.expr, scope)
        const variants = type === '布尔' ? ['真', '假'] : receipt(type) ? ['成功', '失败'] : this.enums.get(type)?.values
        if (!variants) unsupported(item, '分辨 ' + type)
        const missing = new Set(variants)
        let exits = true, result = expected
        for (const branch of item.branches) {
            const inner = new Scope(scope)
            for (const p of branch.patterns) {
                if (!missing.delete(p.name)) fail(p, 'E204', '分支重复或不属于 ' + type)
                if (receipt(type)) {
                    if (branch.patterns.length !== 1 || p.names.length !== 1) fail(p, 'E204', '回执的每个分支须绑定一个值')
                    branch.slot = inner.define(p, p.names[0], p.name === '成功' ? element(type) : '文本')
                } else if (p.names.length) fail(p, 'E204', '该分支不带绑定值')
            }
            if (item.asValue) result = this.expression(branch.body, inner, result)
            else if (!this.block(branch.body, inner)) exits = false
        }
        if (missing.size) fail(item, 'E204', '分辨没有覆盖 ' + [...missing].join('、'))
        return item.asValue ? result : exits
    }
    expression(e, scope, expected, at = e) {
        if (++this.depth > 180) limit(e, '表达式深度')
        e.type = this.infer(e, scope, expected)
        --this.depth
        return expect(at, e.type, expected)
    }
    infer(e, scope, expected) {
        switch (e.kind) {
            case 'literal': return e.value === null ? '空' : typeof e.value === 'boolean' ? '布尔' : '文本'
            case 'number': {
                const number = literal(e)
                e.value = number.value
                return number.type
            }
            case 'name': {
                if (scope.phase === 'old' && ['结果', '失败原因'].includes(e.name)) fail(e, 'E301', '调用前不存在 ' + e.name)
                if (e.name === '结果' && scope.phase === 'ensures') {
                    e.slot = scope.fn.resultSlot
                    return receipt(scope.fn.result) ? element(scope.fn.result) : scope.fn.result
                }
                if (e.name === '失败原因' && scope.phase === 'onFailure') {
                    e.slot = scope.fn.resultSlot
                    return '文本'
                }
                const cell = scope.lookup(e.name)
                if (cell) {
                    if (scope.capture && (cell.type === '任务组' || cell.type.startsWith('任务['))) fail(e, 'E302', '不能捕获任务或任务组')
                    e.slot = cell.slot
                    e.signature = cell.signature
                    return cell.type
                }
                const constant = this.constants.get(e.name)
                if (constant) {
                    e.constant = e.name
                    return constant.type
                }
                const fn = this.routines.get(e.name)
                if (e.comparator && fn && !fn.operation) {
                    scope.effects.calls.add(fn)
                    if (scope.fn && scope.phase !== 'body') this.contractEdges.push([scope.fn, fn, e])
                    e.named = fn.name
                    e.signature = { inputs: fn.params.map(p => p.type), result: fn.result }
                    return '函数值[' + [...e.signature.inputs, fn.result].join(',') + ']'
                }
                bad(e, '没有绑定 ' + e.name)
                break
            }
            case 'lambda': {
                if (e.params.length > 31) limit(e, '匿名函数形参数量')
                const inner = new Scope(scope)
                inner.phase = 'lambda'
                inner.capture = { begin: scope.slots.next, used: new Set(), parent: scope.capture }
                for (const p of e.params) {
                    if (p.mutable) fail(p, 'E115', '匿名函数不能使用可变参数')
                    p.type = ordinary(p, this.type(p.type, p))
                    p.slot = inner.define(p, p.name, p.type)
                }
                const result = ordinary(e, this.expression(e.expr, inner))
                e.captures = [...inner.capture.used]
                e.signature = { inputs: e.params.map(p => p.type), result }
                return '函数值[' + [...e.signature.inputs, result].join(',') + ']'
            }
            case 'list': {
                let inner = expected && list(expected) ? element(expected) : ''
                for (const item of e.items) inner = ordinary(item, this.expression(item, scope, inner))
                return '列表[' + inner + ']'
            }
            case 'field': {
                if (e.object.kind === 'name' && this.enums.has(e.object.name)) {
                    if (!this.enums.get(e.object.name).values.includes(e.name)) bad(e, '未知枚举值 ' + e.name)
                    e.enumValue = true
                    return e.object.name
                }
                const owner = this.records.get(this.expression(e.object, scope))
                if (!owner?.index.has(e.name)) bad(e, '未知结构字段 ' + e.name)
                e.index = owner.index.get(e.name)
                return owner.params[e.index].type
            }
            case 'index': {
                const type = this.expression(e.object, scope)
                this.expression(e.index, scope, '整数')
                if (type === '文本') return '文本'
                if (!list(type) || type === '列表[]') bad(e, '下标需要文本或具体列表')
                return element(type)
            }
            case 'call': return this.call(e, scope, expected)
            case 'match': return this.match(e, scope, expected)
            case 'unary': {
                const type = this.expression(e.expr, scope)
                if (e.op === '非' || e.op === '!') return expect(e, type, '布尔')
                if (e.op === '~') return expect(e, type, '整数')
                if (!numeric(type, this.units)) bad(e, '取负需要数值')
                return type
            }
            case 'binary': return this.binary(e, scope)
            default: throw new Error('未知表达式节点 ' + e.kind)
        }
    }
    binary(e, scope) {
        const { op } = e
        let a = this.expression(e.left, scope)
        const b = this.expression(e.right, scope, list(a) && a !== '列表[]' && e.right.kind === 'list' ? a : null)
        if (a === '列表[]' && list(b)) a = e.left.type = b
        ordinary(e.left, a)
        ordinary(e.right, b)
        if (op === '且' || op === '或') {
            expect(e, a, '布尔')
            return expect(e, b, '布尔')
        }
        if (['<<', '>>', '&', '|', '^'].includes(op)) {
            expect(e, a, '整数')
            return expect(e, b, '整数')
        }
        if (numeric(a, this.units) && numeric(b, this.units)) {
            const left = dimension(a), right = dimension(b)
            if (scope.phase === 'declared' && (real(a) || real(b) || fixed(a) || fixed(b))) {
                bad(e, '常量运算支持整数、整数单位和文本拼接')
            }
            if (fixed(a) || fixed(b)) {
                if (real(a) || real(b) || op === '%') bad(e, '定点只与定点或整数运算')
                if (op === '*' || op === '/') return fixedType(combine(left, right, op === '/', e))
                if (left !== right) bad(e, '量纲不同')
                return comparison.has(op) ? '布尔' : fixedType(left)
            }
            const floating = real(a) || real(b) || op === '/'
            if (op === '*' || op === '/') return quantity(combine(left, right, op === '/', e), floating)
            if (left !== right) bad(e, a + ' 与 ' + b + ' 不能混用')
            if (op === '%' && (floating || left.includes('·'))) bad(e, '余数需要整数或单一整数单位')
            if (comparison.has(op)) return '布尔'
            return quantity(left, floating)
        }
        if (a === b && a === '文本' && op === '+') return '文本'
        if (a === b && (op === '==' || op === '!=' || (a === '文本' && comparison.has(op)))) return '布尔'
        bad(e, a + ' 与 ' + b + ' 不支持 ' + op)
    }
    call(e, scope, expected) {
        const local = scope.lookup(e.name)
        if (local?.signature) {
            const { inputs, result } = local.signature
            if (inputs.length !== e.args.length) bad(e, '函数值参数个数不匹配')
            for (const [i, arg] of e.args.entries()) {
                if (arg.label || arg.mutable) unsupported(arg, '函数值调用中的具名或可变参数')
                this.expression(arg.expr, scope, inputs[i], e)
                arg.index = i
            }
            e.indirect = local.slot
            return result
        }
        const fn = this.routines.get(e.name) || this.records.get(e.name)
        if (!fn) return this.builtin(e, scope, expected)
        if (fn.operation && scope.pure) fail(e, 'E304', '纯函数或契约不能调用操作')
        if (fn.kind === 'routine') {
            scope.effects.calls.add(fn)
            if (scope.phase !== 'body') this.contractEdges.push([scope.fn, fn, e])
        }
        const bound = new Set(), written = new Set()
        let named = false
        for (const [i, arg] of e.args.entries()) {
            if (arg.label) named = true
            else if (named) bad(arg, '位置实参必须先于具名实参')
            const index = arg.label ? fn.index.get(arg.label) : i
            const parameter = fn.params[index]
            if (!parameter || bound.has(index)) bad(e, '参数多余、重复或名称无效')
            bound.add(index)
            // 仅标注目标位置，绝不重排实参树。运行时仍按源码顺序求值。
            arg.index = index
            if (arg.mutable !== parameter.mutable) fail(arg, 'E115', parameter.name + ' 的可变标注与声明不一致')
            if (arg.mutable) {
                const binding = scope.lookup(arg.expr.name)
                if (!binding?.mutable || binding.type !== parameter.type) fail(arg, 'E115', '可变实参必须是同型、可写的局部变量')
                if (written.has(binding.slot)) fail(arg, 'E115', arg.expr.name + ' 不能在一次调用中写回两次')
                written.add(binding.slot)
            }
            this.expression(arg.expr, scope, parameter.type, e)
        }
        if (bound.size !== fn.params.length) bad(e, '调用缺少实参')
        e.record = fn.kind === 'record'
        return e.record ? e.name : fn.result
    }
    builtin(e, scope, expected) {
        const args = e.args
        const count = n => { if (args.length !== n) bad(e, e.name + ' 需要 ' + n + ' 个参数') }
        const arg = (i, type) => this.expression(args[i].expr, scope, type, e)
        const displayable = a => {
            const type = this.expression(a.expr, scope)
            if (type === '任务组') fail(e, 'E302', e.name + ' 不能直接显示资源句柄 任务组')
            if (type.startsWith('任务[')) fail(e, 'E302', e.name + ' 不接受任务句柄，请先等待任务并处理结果')
            ordinary(a, type)
        }
        for (const a of args) {
            if (a.mutable) fail(a, 'E115', '内置调用不接受可变标记')
            if (a.label) unsupported(a, '内置调用的具名实参')
        }
        if (scope.pure && ['输出', '终止', '参数'].includes(e.name)) fail(e, 'E304', '纯函数或契约不能调用 ' + e.name)
        if (e.name === '输出' || e.name === '参数') scope.effects.terminal = true
        e.builtin = e.name
        switch (e.name) {
            case '输出':
                for (const a of args) displayable(a)
                return '空'
            case '终止':
                count(1)
                arg(0, '文本')
                return '空'
            case '参数':
                count(0)
                return '列表[文本]'
            case '等待': {
                count(1)
                const t = arg(0)
                if (scope.pure || !t.startsWith('任务[')) fail(e, 'E302', '等待 需要所属任务组内的任务')
                return element(t)
            }
            case '排序': {
                if (args.length !== 1 && args.length !== 2) bad(e, '排序需要列表和可选的比较器')
                const t = arg(0)
                if (!list(t) || t === '列表[]') bad(e, '排序需要有具体元素类型的列表')
                const inner = element(t)
                if (args.length === 1) {
                    if (!numeric(inner, this.units) && !['文本', '布尔'].includes(inner)) bad(e, '排序需要显式比较器')
                } else {
                    const compare = args[1].expr
                    compare.comparator = true
                    arg(1)
                    const sig = compare.signature
                    if (!sig || sig.inputs.length !== 2 || !sig.inputs.every(v => v === inner) || sig.result !== '布尔') {
                        bad(compare, '排序需要一个接收两个元素、返回布尔的纯函数')
                    }
                }
                return t
            }
            case '成功': {
                count(1)
                const inner = arg(0, expected && receipt(expected) ? element(expected) : null)
                return '回执[' + ordinary(e, inner) + ']'
            }
            case '失败':
                count(1)
                arg(0, '文本')
                if (!expected || !receipt(expected)) fail(e, 'E302', '失败 需要明确的回执类型')
                return expected
            case '原值': {
                count(1)
                if (!['ensures', 'onFailure'].includes(scope.phase) || e.piped) {
                    fail(e, 'E301', '原值只能写在保证中，不可嵌套或接受管道输入')
                }
                const old = new Scope(scope)
                old.phase = 'old'
                return ordinary(e, this.expression(args[0].expr, old, expected))
            }
            case '成员': {
                count(1)
                const type = args[0].expr
                if (type.kind !== 'name' || !this.enums.has(type.name)) bad(type, '成员 需要枚举名')
                return '列表[' + type.name + ']'
            }
            case '追加': {
                count(2)
                const target = args[0].expr
                if (scope.phase !== 'body' || target.kind !== 'name' || !scope.lookup(target.name)?.mutable) {
                    bad(e, '追加 需要可变的列表变量')
                }
                const t = arg(0)
                if (!list(t)) bad(e, '追加 需要列表')
                arg(1, element(t))
                return '空'
            }
            case '范围': case '整除':
                count(2)
                arg(0, '整数')
                arg(1, '整数')
                return e.name === '范围' ? '列表[整数]' : '整数'
            case '长度': {
                count(1)
                const t = arg(0)
                if (t !== '文本' && !list(t)) bad(e, '长度 需要文本或列表')
                return '整数'
            }
            case '数量': {
                count(1)
                const t = arg(0)
                if (!numeric(t, this.units) || !dimension(t)) bad(e, '数量 需要单位值')
                return fixed(t) ? '定点' : real(t) ? '小数' : '整数'
            }
            case '定点': {
                count(1)
                // 字面量的有效位数可能超过 int64，更不能先转换成小数。
                const expr = args[0].expr
                const minus = expr.kind === 'unary' && expr.op === '-'
                const token = minus ? expr.expr : expr
                const text = token.kind === 'literal' && typeof token.value === 'string'
                if (!expr.parenthesized && !token.parenthesized && (token.kind === 'number' || (text && !minus))) {
                    if (token.shift > 0 && /[.e]/u.test(token.digits)) bad(e, '定点不能采用小数缩写单位')
                    const digits = text ? token.value : (minus ? '-' : '') + token.digits
                    e.decimal = decimal.parse(digits, token.shift)
                    if (!e.decimal) fail(e, 'E114', decimal.formatError)
                    return fixedType(token.unit)
                }
                if (scope.phase === 'declared') bad(e, '定点常量需要十进制字面量')
                const t = arg(0)
                if (!numeric(t, this.units) || real(t)) bad(e, '定点接收十进制字面量、整数或整数单位值')
                return fixedType(dimension(t))
            }
            case '试定点':
                count(1)
                arg(0, '文本')
                return '回执[定点]'
            case '按刻度':
                count(2)
                arg(0, '整数')
                arg(1, '整数')
                return '定点'
            case '定点文本': case '试刻度': case '舍入': {
                count(e.name === '舍入' ? 3 : 2)
                const t = arg(0)
                if (!fixed(t)) bad(e, '需要定点值')
                arg(1, '整数')
                if (e.name === '舍入') {
                    arg(2, '文本')
                    return t
                }
                return e.name === '定点文本' ? '文本' : '回执[整数]'
            }
            case '约乘': case '约除': {
                count(4)
                const a = arg(0), b = arg(1)
                if (![a, b].every(t => numeric(t, this.units) && !real(t))) bad(e, '需要两个定点值或整数')
                arg(2, '整数')
                arg(3, '文本')
                return fixedType(combine(dimension(a), dimension(b), e.name === '约除', e))
            }
            case '分摊': {
                if (args.length < 2) bad(e, '分摊需要总额和权重列表')
                const t = arg(0)
                if (!numeric(t, this.units) || real(t)) bad(e, '分摊需要整数或定点总额')
                count(fixed(t) ? 3 : 2)
                arg(1, '列表[整数]')
                if (fixed(t)) arg(2, '整数')
                return '回执[列表[' + t + ']]'
            }
            case '文本':
                count(1)
                displayable(args[0])
                return '文本'
            case '拼接':
                count(2)
                arg(0, '列表[文本]')
                arg(1, '文本')
                return '文本'
            case '包含': case '开头': case '结尾':
                count(2)
                arg(0, '文本')
                arg(1, '文本')
                return '布尔'
            case '整数': case '试整数': case '是整数':
                count(1)
                if (e.name !== '试整数') arg(0, '文本')
                else if (!['文本', '定点'].includes(arg(0))) bad(e, '试整数需要文本或无单位定点')
                return e.name === '试整数' ? '回执[整数]' : e.name === '整数' ? '整数' : '布尔'
            default: unsupported(e, '调用 ' + e.name)
        }
    }
}
function check(tree) { return new Checker().check(tree) }
module.exports = { check, list, receipt }
