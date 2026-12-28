'use strict'

// 对外仅接收源码字符串。没有从对象反序列化执行树、读取文件或调用宿主的入口。
const { Fault, start, limit } = require('./诊断.cjs')
const { parseProgram } = require('./语法.cjs')
const { check } = require('./检查.cjs')
const { Interpreter } = require('./执行.cjs')

function diagnostic(error, file) {
    if (error instanceof Fault) return error.diagnostic(file)
    if (error instanceof RangeError && error.message.includes('call stack')) {
        return new Fault('R002', start, '参照执行器超出宿主调用深度').diagnostic(file)
    }
    throw error
}
function parse(source, { file = '输入.qm' } = {}) {
    if (typeof file !== 'string') throw new TypeError('file 应为字符串')
    try {
        return { ok: true, ast: parseProgram(source), diagnostic: null }
    } catch (error) {
        return { ok: false, ast: null, diagnostic: diagnostic(error, file) }
    }
}
function run(source, { file = '输入.qm', args = [], mode = 'main', maxSteps = 100_000_000, maxOutput = 16 * 1024 * 1024 } = {}) {
    if (mode !== 'main' && mode !== 'test') throw new TypeError('mode 必须是 main 或 test')
    if (typeof file !== 'string' || !Array.isArray(args)) {
        throw new TypeError('file 应为字符串，args 应为字符串数组')
    }
    if (![maxSteps, maxOutput].every(n => Number.isSafeInteger(n) && n > 0)) throw new TypeError('预算须为正整数')
    let vm, issue = null
    try {
        if (args.length > 1_000_000) limit(start, '参数数量')
        let inputBytes = 0
        for (const arg of args) {
            if (typeof arg !== 'string') throw new TypeError('args 应为字符串数组')
            inputBytes += Buffer.byteLength(arg)
            if (inputBytes > 16 * 1024 * 1024) limit(start, '参数字节数')
        }
        const code = check(parseProgram(source))
        vm = new Interpreter(code, { args: [...args], mode, maxSteps, maxOutput })
        vm.execute()
    } catch (error) {
        issue = diagnostic(error, file)
    }
    return {
        ok: !issue, stdout: vm ? vm.output.join('') : '', tests: vm ? vm.tests : [],
        diagnostic: issue, steps: vm ? vm.steps : 0
    }
}
module.exports = { run, parse }
