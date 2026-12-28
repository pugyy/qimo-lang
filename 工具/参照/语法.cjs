'use strict'

// 递归下降。每个节点保存原始位置，数值原文也保留到语义检查，AST 可用 JSON 交换。
const { scan } = require('./扫描.cjs')
const { fail, unsupported, limit, start } = require('./诊断.cjs')
const reserved = new Set(('末尾 令 常量 可变 结构 联合 单位 函数 操作 私有 枚举 流程 分辨 若 否则 返回 当 继续 跳出 接 ' +
    '任务组 使用 事务 发起 真 假 空 保证 要求 断言 结果 非 且 或 遍历 在 权限 测试 测试权限 判表').split(' '))
const outside = new Set('引入 铭牌 私有 联合 流程 规则 判表 反推 穷举分区 使用 事务'.split(' '))
const precedence = new Map()
for (const [level, ops] of ['或', '且', '== !=', '< <= > >=', '|', '^', '&', '<< >>', '+ -', '* / %'].entries()) {
    for (const op of ops.split(' ')) precedence.set(op, level + 1)
}
const node = (kind, at, props) => ({ kind, line: at.line, column: at.column, ...props })

class Parser {
    constructor(source) {
        this.tokens = scan(source)
        this.pos = 0
        this.depth = 0
        // 单位可在函数后声明。不能将任意紧跟整数的名字误读为量纲。
        this.units = new Set()
        for (const [i, t] of this.tokens.entries()) {
            if (t.text === '单位' && this.tokens[i + 1].kind === 'id') this.units.add(this.tokens[i + 1].text)
        }
    }
    get here() { return this.tokens[this.pos] }
    get word() { return this.here.text }
    take() { return this.tokens[this.pos++] }
    eat(word) {
        if (this.word !== word) return false
        return this.take()
    }
    need(word) {
        return this.eat(word) || fail(this.here, 'E100', '需要「' + word + '」，读到「' + this.word + '」')
    }
    name() {
        if (this.here.kind !== 'id' || reserved.has(this.word)) fail(this.here, 'E100', '需要合法的名字')
        return this.take().text
    }
    skip() { while (this.eat(';')) {} }
    afterLines(word) {
        const save = this.pos
        this.skip()
        if (this.eat(word)) return true
        this.pos = save
        return false
    }
    enter() {
        if (++this.depth > 96) limit(this.here, '语法嵌套上限')
    }
    sequence(open, close, read) {
        this.need(open)
        const items = []
        this.skip()
        while (this.word !== close) {
            items.push(read())
            this.skip()
            if (!this.eat(',')) break
            this.skip()
        }
        this.need(close)
        return items
    }
    type(depth = 0) {
        if (depth > 24) limit(this.here, '类型嵌套上限')
        if (this.eat('空')) return '空'
        let name = this.name()
        if (this.eat('[')) {
            if (!['列表', '回执', '小数', '定点'].includes(name)) unsupported(this.here, '类型 ' + name)
            name += '[' + this.type(depth + 1) + ']'
            this.need(']')
        } else {
            while (this.word === '*' || this.word === '/') name += this.take().text + this.name()
        }
        return name
    }
    params() {
        if (this.word === '[') unsupported(this.here, '泛型声明')
        return this.sequence('(', ')', () => {
            const at = this.here
            const mutable = !!this.eat('可变')
            const name = this.name()
            this.need(':')
            return node('parameter', at, { name, mutable, type: this.type() })
        })
    }
    permissions() {
        return this.sequence('(', ')', () => {
            const at = this.here
            const name = this.name()
            if (name !== '终端') unsupported(at, '权限 ' + name)
            return name
        })
    }
    routine(at) {
        const operation = at.text === '操作'
        const id = this.here
        if (reserved.has(id.text)) fail(at, 'E101', '声明名称无效 ' + id.text)
        const name = this.name()
        const params = this.params()
        const result = this.eat('->') ? this.type() : '空'
        const needsAt = this.eat('需要')
        const needs = needsAt ? this.permissions() : null
        this.skip()
        const restore = this.eat('失败还原')
        this.skip()
        const conditions = []
        while (this.word === '要求' || this.word === '保证') {
            const t = this.take()
            const failureAt = t.text === '保证' && this.eat('失败时')
            const kind = t.text === '要求' ? 'requires' : failureAt ? 'onFailure' : 'ensures'
            conditions.push(node(kind, t, { failureAt, expr: this.expression() }))
            this.skip()
        }
        if (this.word === '失败还原') fail(this.here, 'E115', '失败还原 只允许在契约前出现一次')
        const body = this.block()
        return node('routine', at, { name, id, params, result, needs, needsAt, operation, restore, conditions, body })
    }
    top() {
        const at = this.here
        switch (this.word) {
            case '权限': case '测试权限':
                this.take()
                return node('permissions', at, { test: at.text === '测试权限', names: this.permissions() })
            case '单位':
                this.take()
                return node('unit', at, { name: this.name() })
            case '结构':
                this.take()
                return node('record', at, { name: this.name(), params: this.params() })
            case '枚举': {
                this.take()
                const name = this.name()
                const values = this.group(() => this.name(), true)
                return node('enum', at, { name, values })
            }
            case '函数': case '操作':
                this.take()
                return this.routine(at)
            case '测试': {
                this.take()
                if (this.here.kind !== 'string') fail(this.here, 'E100', '测试需要带引号的名称')
                const name = this.take().value
                const body = this.block()
                if (!body.length) fail(at, 'E100', '测试块不能为空')
                return node('test', at, { name, body })
            }
            case '穷举':
                this.take()
                return node('cases', at, { name: this.name(), domains: this.sequence('(', ')', () => this.expression()) })
            case '常量':
                this.take()
                return this.binding('constant', at)
            default:
                return this.statement()
        }
    }
    program() {
        const items = []
        this.skip()
        while (this.word !== '末尾') {
            items.push(this.top())
            if (this.word !== '末尾') this.need(';')
            this.skip()
        }
        return node('program', start, { items })
    }
    group(read, commas, match = false) {
        this.enter()
        this.skip()
        this.need('{')
        this.skip()
        const values = []
        while (this.word !== '}') {
            if (this.word === '末尾') fail(this.here, 'E100', '块未闭合')
            values.push(read())
            if (this.word !== '}' && !(commas && this.eat(','))) {
                if (match && this.word !== ';') fail(this.here, 'E204', '分辨分支之间需要换行、逗号或分号')
                this.need(';')
            }
            this.skip()
        }
        this.take()
        --this.depth
        return values
    }
    block() { return this.group(() => this.statement(), false) }
    binding(kind, at) {
        const mutable = kind === 'let' && !!this.eat('可变')
        const id = this.here
        const name = this.name()
        const annotation = this.eat(':') ? this.type() : null
        const assignAt = this.need('=')
        return node(kind, at, { name, id, mutable, annotation, assignAt, expr: this.expression() })
    }
    conditional(at) {
        this.enter()
        const expr = this.expression()
        const yes = this.block()
        let no = []
        if (this.afterLines('否则')) {
            this.skip()
            const next = this.eat('若')
            no = next ? [this.conditional(next)] : this.block()
        }
        --this.depth
        return node('when', at, { expr, yes, no })
    }
    statement() {
        const at = this.here
        if (outside.has(this.word)) unsupported(at, this.word + ' 语句或声明')
        switch (this.word) {
            case '令':
                this.take()
                return this.binding('let', at)
            case '任务组': {
                this.take()
                const name = this.name()
                if (this.word === '限时') unsupported(this.here, '限时任务组')
                return node('group', at, { name, body: this.block() })
            }
            case '发起': {
                this.take()
                const name = this.name()
                this.need('=')
                const expr = this.expression()
                if (expr.kind !== 'call' || expr.piped) unsupported(at, '间接发起任务')
                return node('spawn', at, { name, expr })
            }
            case '接': {
                this.take()
                const name = this.name()
                this.need('=')
                const expr = this.expression()
                let handler = null
                const end = this.here
                if (this.afterLines('否则')) handler = node('handler', this.tokens[this.pos - 1], { name: this.name(), body: this.block() })
                return node('receive', at, { name, expr, end, handler })
            }
            case '断言': case '返回':
                this.take()
                return node(at.text === '返回' ? 'return' : 'assert', at, { expr: this.expression() })
            case '若':
                this.take()
                return this.conditional(at)
            case '当':
                this.take()
                return node('while', at, { expr: this.expression(), body: this.block() })
            case '遍历': {
                this.take()
                const names = [this.name()]
                if (this.eat(',')) names.push(this.name())
                this.need('在')
                return node('for', at, { names, expr: this.expression(), body: this.block() })
            }
            case '跳出': case '继续': {
                this.take()
                const level = this.here.kind === 'number' ? this.take().text : '1'
                if (!/^\d+$/u.test(level) || !Number.isSafeInteger(+level) || +level < 1) fail(at, 'E100', '循环层数应为正整数')
                return node('jump', at, { action: at.text, level: +level })
            }
            case '分辨':
                this.take()
                return this.match(at, false)
        }
        const expr = this.expression()
        if (this.eat('=')) return node('set', at, { target: expr, expr: this.expression() })
        if (expr.kind !== 'call') fail(at, 'E100', '独立表达式语句需要调用')
        return node('callStmt', at, { expr })
    }
    match(at, asValue) {
        const expr = this.expression()
        const branches = this.group(() => {
            const first = this.here
            const patterns = []
            do {
                const t = this.here
                const name = ['真', '假'].includes(this.word) ? this.take().text : this.name()
                const names = this.word === '(' ? this.sequence('(', ')', () => this.name()) : []
                patterns.push(node('pattern', t, { name, names }))
            } while (this.eat(','))
            this.need('->')
            this.skip()
            const body = asValue ? this.expression() : this.block()
            return node('branch', first, { patterns, body })
        }, true, true)
        return node('match', at, { expr, asValue, branches })
    }

    arguments() {
        return this.sequence('(', ')', () => {
            let label = null
            if (this.here.kind === 'id' && this.tokens[this.pos + 1].text === ':') {
                label = this.name()
                this.take()
                this.skip()
            }
            const at = this.here
            const mutable = !!this.eat('可变')
            const expr = this.expression()
            if (mutable && expr.kind !== 'name') fail(at, 'E115', '可变实参只能是局部变量')
            return node('argument', at, { label, mutable, expr })
        })
    }
    // 先收完所有普通二元式，再从左至右接管道。括号内的表达式自行开启新的一层。
    expression() {
        this.enter()
        let expr = this.binary(1)
        while (this.eat('▷')) {
            const at = this.here
            const name = this.name()
            const args = this.word === '(' ? this.arguments() : []
            args.unshift(node('argument', expr, { label: null, mutable: false, expr }))
            expr = node('call', at, { name, args, piped: true })
        }
        --this.depth
        return expr
    }
    binary(min) {
        let left = this.prefix()
        while (precedence.get(this.word) >= min) {
            const at = this.take()
            this.skip()
            const right = this.binary(precedence.get(at.text) + 1)
            left = node('binary', at, { op: at.text, left, right })
        }
        return left
    }
    prefix() {
        const at = this.here
        if (['-', '!', '非', '~'].includes(at.text)) {
            this.take()
            // 最小整数只有带负号的整体在 int64 范围内，不能先把绝对值转成 Number。
            if (at.text === '-' && this.here.kind === 'number' && this.word === '9223372036854775808') {
                return this.number(this.take(), true)
            }
            this.enter()
            const expr = this.prefix()
            --this.depth
            return node('unary', at, { op: at.text, expr })
        }
        let expr = this.atom()
        for (;;) {
            const t = this.here
            if (this.eat('[')) {
                const index = this.expression()
                this.need(']')
                expr = node('index', t, { object: expr, index })
            } else if (this.eat('.')) {
                expr = node('field', t, { object: expr, name: this.name() })
            } else if (this.word === '(') {
                if (expr.kind !== 'name') unsupported(t, '间接调用')
                expr = node('call', expr, { name: expr.name, args: this.arguments(), piped: false })
            } else return expr
        }
    }
    number(at, negative = false) {
        const digits = (negative ? '-' : '') + at.text
        let unit = '', shift = 0
        if (/^年.*日$/u.test(this.word)) unsupported(at, '日期字面量')
        if (this.units.has(this.word)) unit = this.take().text
        else if (/^[万亿][元人件次米吨份个]$/u.test(this.word) && this.units.has(this.word[1])) {
            shift = this.word[0] === '万' ? 4 : 8
            unit = this.take().text[1]
        } else if (this.word === '%') {
            const next = this.tokens[this.pos + 1].text
            if ([',', ')', ']', '}', ';', '*', '/', '==', '!=', '>', '>=', '<', '<=', '末尾'].includes(next) ||
                (/[.e]/u.test(digits) && ['+', '-'].includes(next))) {
                this.take()
                shift = -2
            }
        }
        return node('number', at, { digits, unit, shift })
    }
    atom() {
        const at = this.here
        if (this.eat('(')) {
            const expr = this.expression()
            this.need(')')
            expr.parenthesized = true
            return expr
        }
        if (this.word === '[') return node('list', at, { items: this.sequence('[', ']', () => this.expression()) })
        if (this.eat('分辨')) return this.match(at, true)
        if (this.eat('真') || this.eat('假')) return node('literal', at, { value: at.text === '真' })
        if (this.eat('空')) return node('literal', at, { value: null })
        if (at.kind === 'string') return node('literal', at, { value: this.take().value })
        if (at.kind === 'number') return this.number(this.take())
        if (at.text === '函' && this.tokens[this.pos + 1].text === '(') {
            // “函”也是合法的普通名字。只有形参列后跟箭头时才开始匿名函数。
            let i = this.pos + 2
            while (!['末尾', ')', '('].includes(this.tokens[i].text)) ++i
            if (this.tokens[i].text === ')' && this.tokens[i + 1].text === '->') {
                this.take()
                const params = this.params()
                this.need('->')
                return node('lambda', at, { params, expr: this.expression() })
            }
        }
        if (at.text === '从') unsupported(at, at.text + ' 表达式')
        if (this.eat('结果')) return node('name', at, { name: at.text })
        return node('name', at, { name: this.name() })
    }
}
function parseProgram(source) { return new Parser(source).program() }
module.exports = { parseProgram }
