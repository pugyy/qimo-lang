'use strict'

// 数值是 coefficient × 10^(-scale)。去掉无意义的末尾零后再检查精度。
// 运算、舍入和分摊的中间量全用 BigInt，除法不经过二进制浮点数。
const { fail, limit } = require('./诊断.cjs')
const power = n => 10n ** BigInt(n)
const abs = n => n < 0n ? -n : n
const modes = new Set(['四舍五入', '五成双', '向上', '向下', '去尾', '远离零'])
const formatError = '定点格式无效或超出 38 位数字、18 位小数 [E111]'
const success = value => ({ ok: true, value })
const failure = value => ({ ok: false, value })

class Decimal {
    constructor(coefficient, scale) {
        this.coefficient = coefficient
        this.scale = scale
    }
    units(scale) { return this.coefficient * power(scale - this.scale) }
    text(scale = this.scale) {
        const digits = String(abs(this.units(scale))).padStart(scale + 1, '0')
        const sign = this.coefficient < 0n ? '-' : ''
        return sign + (scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits)
    }
}
function normalize(n, scale) {
    while (scale > 0 && n % 10n === 0n) {
        n /= 10n
        --scale
    }
    if (scale > 18 || abs(n) >= power(38)) return null
    return new Decimal(n, scale)
}
function make(n, scale, at) {
    const value = normalize(n, scale)
    if (!value) fail(at, 'E111', '定点值超出 38 位数字或 18 位小数，乘除可用约乘、约除指定舍入')
    return value
}
function parse(text, shift = 0) {
    const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(text.trim())
    if (!match) return null
    const [, sign, whole, fraction = '', exponent = '0'] = match
    const exp = Number(exponent)
    if (Math.abs(exp) > 4096) return null
    const digits = (whole + fraction).replace(/^0+/u, '')
    if (!digits) return new Decimal(0n, 0)
    let count = digits.length, scale = fraction.length - exp - shift
    while (scale > 0 && digits[count - 1] === '0') {
        --scale
        --count
    }
    if (scale > 18 || count + Math.max(0, -scale) > 38) return null
    const n = BigInt(digits.slice(0, count)) * (sign === '-' ? -1n : 1n)
    return new Decimal(scale < 0 ? n * power(-scale) : n, Math.max(scale, 0))
}
function from(value) { return typeof value === 'bigint' ? new Decimal(value, 0) : value }
function scaleOf(n, at) {
    if (n < 0n || n > 18n) fail(at, 'E111', '定点小数位应为 0 至 18')
    return Number(n)
}

// 将原始分数放大后只舍入一次。余数按绝对值比较，方向按真实商的符号选择。
function divide(n, d, scale, mode, at) {
    if (!d) fail(at, 'E110', '定点除数不能为零')
    if (mode !== null && !modes.has(mode)) fail(at, 'E111', '舍入方式应为四舍五入、五成双、去尾、向上、向下或远离零')
    if (d < 0n) {
        n = -n
        d = -d
    }
    const scaled = n * power(scale)
    const q = scaled / d, remainder = abs(scaled % d)
    if (!remainder) return make(q, scale, at)
    if (mode === null) fail(at, 'E111', '定点除法无法精确表示，请用约除指定小数位和舍入方式')
    const direction = n < 0n ? -1n : 1n
    const change = mode === '远离零' || (mode === '向上' && n > 0n) || (mode === '向下' && n < 0n) ||
        (mode === '四舍五入' && remainder * 2n >= d) ||
        (mode === '五成双' && (remainder * 2n > d || (remainder * 2n === d && q % 2n !== 0n)))
    return make(q + (change ? direction : 0n), scale, at)
}
function binary(at, op, left, right, scale = 18, mode = null) {
    const a = from(left), b = from(right)
    if (op === '*' || op === '约乘') {
        const n = a.coefficient * b.coefficient
        const places = a.scale + b.scale
        return op === '*' ? make(n, places, at) : divide(n, power(places), scale, mode, at)
    }
    if (op === '/' || op === '约除') {
        return divide(a.coefficient * power(b.scale), b.coefficient * power(a.scale), scale, mode, at)
    }
    const s = Math.max(a.scale, b.scale)
    const x = a.units(s), y = b.units(s)
    switch (op) {
        case '+': return make(x + y, s, at)
        case '-': return make(x - y, s, at)
        case '==': return x === y
        case '!=': return x !== y
        case '<': return x < y
        case '<=': return x <= y
        case '>': return x > y
        case '>=': return x >= y
        default: throw new Error('未处理的定点操作 ' + op)
    }
}

// 先给每项分配向零截断的份额。按余数和原序补齐余量，最后统一恢复负号。
function allocate(amount, weights, digits) {
    if (!weights.length || weights.length > 65536) return failure('分摊需要 1 至 65536 个权重 [E111]')
    if (weights.some(w => w < 0n)) return failure('分摊权重不能为负 [E111]')
    const sum = weights.reduce((a, b) => a + b, 0n)
    if (sum === 0n) return failure('分摊权重不能全为零 [E111]')
    const value = from(amount)
    if (digits < BigInt(value.scale) || digits > 18n) return failure('小数位应在 0 至 18，分摊前请先舍入到指定精度 [E111]')
    const total = abs(value.units(Number(digits)))
    const parts = [], order = []
    let missing = total
    for (const [index, w] of weights.entries()) {
        const product = w * total
        parts.push(product / sum)
        missing -= product / sum
        order.push({ index, remainder: product % sum })
    }
    order.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)
    for (let i = 0; i < Number(missing); ++i) ++parts[order[i].index]
    for (let i = 0; i < parts.length; ++i) {
        const n = value.coefficient < 0n ? -parts[i] : parts[i]
        parts[i] = amount instanceof Decimal ? normalize(n, Number(digits)) : n
        if (parts[i] === null) return failure('分摊结果超出定点范围 [E111]')
    }
    return success(parts)
}
function convert(value, n) {
    if (n === undefined && value.scale) return failure('含小数位，请先显式舍入 [E111]')
    if (n !== undefined && (n < 0n || n > 18n)) return failure('小数位应为 0 至 18 [E114]')
    if (Number(n ?? 0n) < value.scale) return failure('小数位超出指定精度 [E114]')
    const integer = value.units(Number(n ?? 0n))
    if (BigInt.asIntN(64, integer) !== integer) {
        return failure(n === undefined ? '定点值超出整数范围 [E111]' : '换算后的刻度超出 64 位整数范围 [E114]')
    }
    return success(integer)
}
function apply(at, name, args) {
    const [a, b, c, d] = args
    switch (name) {
        case '定点': return from(a)
        case '试定点': {
            if (a.length > 1048576) limit(at, '定点文本长度')
            const value = parse(a)
            return value ? success(value) : failure(formatError)
        }
        case '按刻度':
            if (b < 0n || b > 18n) fail(at, 'E114', '小数位应为 0 至 18')
            return make(a, Number(b), at)
        case '试刻度': return convert(a, b)
        case '分摊': return allocate(a, b, c ?? 0n)
        case '定点文本': {
            const scale = scaleOf(b, at)
            if (scale < a.scale) fail(at, 'E111', '指定小数位会损失精度，请先舍入')
            return a.text(scale)
        }
        case '舍入': return divide(a.coefficient, power(a.scale), scaleOf(b, at), c, at)
        case '约乘': case '约除': return binary(at, name, a, b, scaleOf(c, at), d)
        default: throw new Error('未处理的定点调用 ' + name)
    }
}
module.exports = { Decimal, formatError, parse, binary, apply, convert }
