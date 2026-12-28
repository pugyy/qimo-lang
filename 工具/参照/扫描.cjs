'use strict'

// 按《规范》§2 扫描原文。码点列从 1 起，不用 UTF-16 下标当列号。
const { fail, limit, start } = require('./诊断.cjs')
const aliases = new Map(Object.entries({
    '【': '[', '】': ']', '。': '.', '·': '*', '×': '*', '÷': '/', '−': '-',
    '→': '->', '≤': '<=', '≥': '>=', '≠': '!='
}))
const quotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’']])
const escapes = new Map(Object.entries({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", '”': '”', '’': '’' }))
const pairs = new Set(['->', '!=', '==', '<=', '>=', '<<', '>>', '|>'])
const head = c => c !== undefined && /[\p{L}_〇]/u.test(c)
const digit = c => c >= '0' && c <= '9'
const tail = c => head(c) || (c !== undefined && /\p{Nd}/u.test(c))
function normalize(c) {
    if (c >= '！' && c <= '～') return String.fromCodePoint(c.codePointAt(0) - 0xfee0)
    return aliases.get(c) || c
}

function scan(source) {
    if (typeof source !== 'string') throw new TypeError('需要源码字符串')
    if (Buffer.byteLength(source) > 4 * 1024 * 1024) limit(start, '源码限额')
    const lines = source.replace(/^\uFEFF/u, '').split('\n')
    const tokens = []
    for (let n = 0; n < lines.length; ++n) {
        const chars = Array.from(lines[n])
        const line = n + 1
        const offset = tokens.length
        let i = 0
        function push(kind, text, column, value) {
            if (tokens.length >= 262144) limit({ line, column }, '词数限额')
            if (tokens.length - offset >= 65536) fail({ line, column }, 'E100', '本行词数过多')
            const token = { kind, text, line, column }
            if (value !== undefined) token.value = value
            tokens.push(token)
        }
        // 即使处于注释里也不能接受 NUL 或损坏的 Unicode。
        for (let k = 0; k < chars.length; ++k) {
            if (/[\u0000\uD800-\uDFFF]/u.test(chars[k])) fail({ line, column: k + 1 }, 'E101', '无效源码字符')
        }
        while (i < chars.length) {
            const column = i + 1
            const c = chars[i++]
            if (' \t\r　'.includes(c)) continue
            if (c === '#' || c === '＃' || (c === '/' && chars[i] === '/')) break
            if (quotes.has(c)) {
                const end = quotes.get(c)
                let text = ''
                while (i < chars.length && chars[i] !== end && chars[i] !== '\r') {
                    const item = chars[i++]
                    if (item !== '\\') text += item
                    else {
                        if (!escapes.has(chars[i])) fail({ line, column: i }, 'E101', '未知的文本转义')
                        text += escapes.get(chars[i++])
                    }
                }
                if (chars[i++] !== end) fail({ line, column }, 'E101', '文本未闭合')
                // 词面与内容分开，带引号的操作符和关键字始终是普通文本。
                push('string', '"', column, text)
                continue
            }
            let op = normalize(c)
            if (digit(op)) {
                let text = op
                const digits = () => {
                    while (digit(normalize(chars[i]))) text += normalize(chars[i++])
                }
                digits()
                if (normalize(chars[i]) === '.' && digit(normalize(chars[i + 1]))) {
                    text += '.'
                    ++i
                    digits()
                }
                if (/^[eE]$/u.test(normalize(chars[i])) && (digit(normalize(chars[i + 1])) ||
                    ['+', '-'].includes(normalize(chars[i + 1])))) {
                    text += 'e'
                    ++i
                    if (['+', '-'].includes(normalize(chars[i]))) text += normalize(chars[i++])
                    if (!digit(normalize(chars[i]))) fail({ line, column }, 'E110', '指数没有数字')
                    digits()
                }
                if (text.length > 2048) fail({ line, column }, 'E110', '数字过长')
                push('number', text, column)
                continue
            }
            if (head(c)) {
                while (tail(chars[i])) ++i
                if (i - column + 1 > 1024) fail({ line, column }, 'E100', '标识符过长')
                const text = chars.slice(column - 1, i).join('')
                if (text === '末尾') fail({ line, column }, 'E100', '末尾是保留词')
                push('id', text, column)
                continue
            }
            if (op.length === 1) {
                const two = op + normalize(chars[i])
                if (pairs.has(two)) {
                    ++i
                    op = two === '|>' ? '▷' : two
                } else if (!'()[]{}.:,;+-*/%=<>!&|^~▷'.includes(op)) {
                    fail({ line, column }, 'E100', '无法识别的符号 ' + c)
                }
            }
            push('symbol', op, column)
        }
        push('symbol', ';', chars.length + 1)
    }
    tokens.push({ kind: 'end', text: '末尾', line: lines.length, column: Array.from(lines.at(-1)).length + 1 })
    return tokens
}
module.exports = { scan }
