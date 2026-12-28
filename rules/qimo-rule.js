'use strict'
// 同一份 ABI 适配器供 Node.js、浏览器主线程和独立 Worker 使用。
// 只加载自行生成或已核实来源的刻印表。实例化 Wasm 会执行代码。
;(function install(runtime) {
    const api = runtime()
    if (typeof module === 'object' && module.exports) {
        module.exports = api
        return
    }

    function serve(factory) {
        const {loadTable, RuleInputError} = factory()
        let table
        self.onmessage = ({data}) => {
            try {
                if (data.type === 'load') {
                    table = undefined
                    table = loadTable(data.bytes)
                    const {abi,name,inputs,output,outputScale,rows} = table.meta
                    // 查询前只传界面要用的列定义，明细行随实例保留在 Worker 内。
                    self.postMessage({type:'ready', meta:{abi,name,inputs,output,outputScale,rowCount:rows.length}})
                } else if (data.type === 'decide' && table) {
                    self.postMessage({type:'result', result:table.decide(...data.cells)})
                } else {
                    throw Error('请先载入刻印表')
                }
            } catch (err) {
                if (err instanceof RuleInputError) {
                    self.postMessage({type:'invalid', message:err.message, column:err.column})
                } else {
                    table = undefined
                    const message = err instanceof WebAssembly.CompileError
                        ? '无法编译。请选择契墨刻印的 Wasm 文件，并确认浏览器允许 WebAssembly。'
                        : err instanceof SyntaxError || err instanceof TypeError
                        ? '刻印表的元数据格式有误。' : err.message
                    self.postMessage({type:'error', message})
                }
            }
        }
    }

    function createWorker() {
        // file:// 下不依赖跨文件读取或 importScripts。仅序列化本脚本的固定函数，
        // 用户文件、字段和查询值全部通过结构化克隆传入，不拼入脚本。
        const code = "'use strict';\n(" + serve.toString() + ')(' + runtime.toString() + ')'
        const url = URL.createObjectURL(new Blob([code], {type:'text/javascript'}))
        try { return new Worker(url, {name:'契墨查表'}) }
        finally { URL.revokeObjectURL(url) }
    }

    globalThis.QimoRule = Object.freeze({...api, createWorker})
})(function runtime() {
    // 刻印表没有 WASI 导入。读取一次元数据，可反复调用同一个实例。
    class RuleInputError extends Error {
        constructor(message, column) {
            super(message)
            if (column !== undefined) this.column = column
        }
    }
    function loadTable(bytes) {
        const mod = new WebAssembly.Module(bytes)
        const sections = WebAssembly.Module.customSections(mod, 'qimo')
        if (sections.length !== 1 || WebAssembly.Module.imports(mod).length)
            throw Error('需要独立的契墨刻印表')
        const meta = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(sections[0]))
        if (meta?.abi !== 1 || !Array.isArray(meta.inputs) || !Array.isArray(meta.rows))
            throw Error('表的 ABI 或参数个数不匹配')

        const scaleOK = s => s === undefined || Number.isInteger(s) && s >= 0 && s <= 18
        const text = s => typeof s === 'string' &&
            (String.prototype.isWellFormed ? s.isWellFormed() : !/[\uD800-\uDFFF]/u.test(s))
        if (!text(meta.name) || !text(meta.output) || !scaleOK(meta.outputScale) ||
            meta.inputs.length < 1 || meta.inputs.length > 64 || meta.rows.length === 0 ||
            !meta.rows.every(r => text(r?.value) && text(r.reason)) ||
            !meta.inputs.every(c => text(c?.name) && text(c.type) && scaleOK(c.scale) &&
                Array.isArray(c.items) && c.items.every(text) && new Set(c.items).size === c.items.length))
            throw Error('刻印表元数据无效')
        const {qimo_match:match} = new WebAssembly.Instance(mod).exports
        if (typeof match !== 'function' || match.length !== meta.inputs.length)
            throw Error('表的 ABI 或参数个数不匹配')

        function decide(...cells) {
            if (cells.length !== meta.inputs.length) throw new RuleInputError('参数个数不匹配')
            const args = cells.map((value,index) => {
                const {items,scale} = meta.inputs[index]
                // BigInt 直接传递 ABI 刻度值。文本允许枚举名称、整数或精确十进制。
                if (typeof value === 'string') {
                    if (items.length) {
                        const id = items.indexOf(value)
                        if (id < 0) throw new RuleInputError('枚举值不存在', index)
                        value = BigInt(id)
                    } else {
                        const m = /^(-?[0-9]+)(?:\.([0-9]+))?$/.exec(value)
                        if (!m || (m[2] || '').length > (scale ?? 0)) throw new RuleInputError('精度或数字格式不符', index)
                        value = BigInt(m[1] + (m[2] || '').padEnd(scale ?? 0,'0'))
                    }
                }
                if (typeof value !== 'bigint' || BigInt.asIntN(64,value) !== value)
                    throw new RuleInputError('需要有符号 64 位整数', index)
                return value
            })
            const row = match(...args)
            if (row === 0) throw new RuleInputError('输入不合法')
            if (!Number.isInteger(row) || row < 1 || row > meta.rows.length) throw Error('行号超出元数据')
            const {value,reason} = meta.rows[row - 1]
            return {row,value,reason}
        }
        return {meta,decide}
    }
    return {loadTable, RuleInputError}
})
