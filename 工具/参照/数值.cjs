'use strict'

// 整数在每一个运算节点检查，而非只检查最终结果。复合单位是类型信息，不触发浮点转换。
const { fail, limit } = require('./诊断.cjs')
const MIN = -(1n << 63n), MAX = (1n << 63n) - 1n
const fits = n => n >= MIN && n <= MAX
const real = type => type === '小数' || type.startsWith('小数[')
const fixed = type => type === '定点' || type.startsWith('定点[')
const fixedType = unit => unit ? '定点[' + unit + ']' : '定点'
const numeric = (type, units) => type === '整数' || real(type) || fixed(type) || units.has(type) ||
    (type.includes('·') && !type.includes('['))
const element = type => type.slice(type.indexOf('[') + 1, -1)
function dimension(type) {
    if (type === '整数' || type === '小数' || type === '定点') return ''
    return real(type) || fixed(type) ? element(type) : type
}
function quantity(unit, floating) {
    if (!floating) return unit || '整数'
    return unit ? '小数[' + unit + ']' : '小数'
}

// 将分子分母分别展开，合并同名指数后按码点排序。例如 米/秒 乘 秒 得 米。
const order = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))
function combine(a, b, divide, at) {
    if (!a && !b) return ''
    const powers = new Map()
    function add(unit, sign) {
        if (!unit) return
        const [numerator, ...denominator] = unit.split('/')
        const count = (key, n) => powers.set(key, (powers.get(key) || 0) + n)
        if (numerator !== '1') for (const name of numerator.split('·')) count(name, sign)
        for (const name of denominator) count(name, -sign)
    }
    add(a, 1)
    add(b, divide ? -1 : 1)
    const top = [], bottom = []
    for (const key of [...powers.keys()].sort(order)) {
        const exponent = powers.get(key)
        for (let i = 0; i < Math.abs(exponent); ++i) (exponent > 0 ? top : bottom).push(key)
    }
    if (top.length + bottom.length > 64) limit(at, '单位维数上限')
    return (top.join('·') || (bottom.length ? '1' : '')) + bottom.map(s => '/' + s).join('')
}
function checked(value, at) {
    if (typeof value === 'bigint') {
        if (!fits(value)) fail(at, 'E110', '整数溢出')
    } else if (!Number.isFinite(value)) fail(at, 'E110', '小数超出可表示范围')
    return value
}
function promote(value, at) {
    if (typeof value === 'number') return value
    const n = Number(value)
    if (BigInt(n) !== value) fail(at, 'E110', '整数转小数会丢失精度，请使用整除')
    return n
}
function readInteger(text) {
    if (!/^[+-]?\d+$/u.test(text)) return null
    const digits = text.replace(/^[+-]?0*/u, '')
    if (digits.length > 19) return null
    const n = BigInt((text.startsWith('-') ? '-' : '') + (digits || '0'))
    return fits(n) ? n : null
}
function literal(at) {
    const { digits, unit, shift } = at
    const [body, exponent] = digits.split('e')
    const [whole, fraction = ''] = body.split('.')
    let value
    if (exponent === undefined && fraction.length <= shift) {
        value = BigInt(whole + fraction + '0'.repeat(shift - fraction.length))
        if (!fits(value)) fail(at, 'E110', '整数超出 64 位范围')
    } else {
        if (Math.abs(Number(exponent || '0')) > 4096) fail(at, 'E110', '指数超出范围')
        // 先移动十进制小数点再转换一次，不对已舍入的二进制小数再乘万、亿。
        value = checked(Number(body + 'e' + (Number(exponent || '0') + shift)), at)
    }
    return { value, type: quantity(unit, typeof value === 'number') }
}
function numberText(value) {
    if (Object.is(value, -0)) return '-0.0'
    if (typeof value === 'number' && Math.abs(value) >= 1e15) return value.toExponential().replace('e+', 'e')
    return String(value)
}
function arithmetic(at, op, a, b) {
    if (op === '/' || typeof a === 'number' || typeof b === 'number') {
        a = promote(a, at)
        b = promote(b, at)
    }
    if ((op === '/' || op === '%' || op === '整除') && (b === 0 || b === 0n)) fail(at, 'E110', '除数为零')
    switch (op) {
        case '+': return checked(a + b, at)
        case '-': return checked(a - b, at)
        case '*': return checked(a * b, at)
        case '/': case '整除': return checked(a / b, at)
        case '%': return a % b
        case '&': return a & b
        case '|': return a | b
        case '^': return a ^ b
        case '<<': case '>>':
            if (b < 0n || b > 63n) fail(at, 'E110', '移位越界')
            return op === '<<' ? BigInt.asIntN(64, a << b) : a >> b
        case '==': return a === b
        case '!=': return a !== b
        case '<': return a < b
        case '>': return a > b
        case '<=': return a <= b
        case '>=': return a >= b
        default: throw new Error('未处理的数值操作 ' + op)
    }
}
module.exports = {
    real, fixed, fixedType, numeric, element, dimension, quantity, combine, checked, readInteger, literal, numberText, arithmetic, order
}
