'use strict'

// 只在公开 API 边界将已知的源语言错误转成数据。实现自身的错误不能算作语言拒绝。
class Fault extends Error {
    constructor(code, at, message) {
        super(message)
        this.code = code
        this.line = at.line
        this.column = at.column
    }
    diagnostic(file) {
        return { code: this.code, message: this.message, file, line: this.line, column: this.column }
    }
}
const start = { line: 1, column: 1 }
function fail(at, code, message) { throw new Fault(code, at, message) }
function unsupported(at, detail) { fail(at, 'R001', '参照执行器不支持' + detail) }
function limit(at, detail) { fail(at, 'R002', '参照执行器超出' + detail) }
module.exports = { Fault, fail, unsupported, limit, start }
