'use strict'
// 刻印表没有 WASI 导入。读取一次元数据，可反复调用同一个实例。
function loadTable(bytes) {
    const mod = new WebAssembly.Module(bytes)
    const sections = WebAssembly.Module.customSections(mod, 'qimo')
    if (sections.length !== 1 || WebAssembly.Module.imports(mod).length)
        throw Error('需要独立的契墨刻印表')
    const meta = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(sections[0]))
    const {qimo_match:match} = new WebAssembly.Instance(mod).exports
    if (meta.abi !== 1 || !Array.isArray(meta.inputs) || !Array.isArray(meta.rows) ||
        typeof match !== 'function' || match.length !== meta.inputs.length)
        throw Error('表的 ABI 或参数个数不匹配')

    function decide(...cells) {
        if (cells.length !== meta.inputs.length) throw Error('参数个数不匹配')
        const args = cells.map((value,index) => {
            const {items,scale} = meta.inputs[index]
            // BigInt 直接传递 ABI 刻度值。文本允许枚举名称、整数或精确十进制。
            if (typeof value === 'string') {
                if (items.length) {
                    const id = items.indexOf(value)
                    if (id < 0) throw Error('枚举值不存在')
                    value = BigInt(id)
                } else {
                    const m = /^(-?[0-9]+)(?:\.([0-9]+))?$/.exec(value)
                    if (!m || (m[2] || '').length > (scale ?? 0)) throw Error('精度或数字格式不符')
                    value = BigInt(m[1] + (m[2] || '').padEnd(scale ?? 0,'0'))
                }
            }
            if (typeof value !== 'bigint' || BigInt.asIntN(64,value) !== value)
                throw Error('需要有符号 64 位整数')
            return value
        })
        const row = match(...args)
        if (row === 0) throw Error('输入不合法')
        if (row < 1 || row > meta.rows.length) throw Error('行号超出元数据')
        const {value,reason} = meta.rows[row - 1]
        return {row,value,reason}
    }
    return {meta,decide}
}
module.exports = {loadTable}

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
