'use strict'
// 保留原有 require('./match.cjs') 和命令行，浏览器共用同一套 ABI 和输入检查。
const {loadTable, RuleInputError} = require('./qimo-rule.js')
module.exports = {loadTable, RuleInputError}

if (require.main === module) {
    try {
        const [file,...args] = process.argv.slice(2)
        const {decide} = loadTable(require('node:fs').readFileSync(file))
        // 命令行统一收十进制 i64，避免先经过 JS Number 而损失大整数精度。
        const values = args.map(s => {
            if (!/^-?[0-9]+$/.test(s)) throw Error('需要十进制整数')
            return BigInt(s)
        })
        console.log(JSON.stringify(decide(...values)))
    } catch (err) {
        console.error(err.message)
        process.exitCode = 1
    }
}
