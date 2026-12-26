// 独立进程验证调试器、语言服务、包复装和两个编译目标。只依赖 Node 内置模块。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawnSync, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { createHash } = require('node:crypto')
const [tool, work, mode] = process.argv.slice(2)
const temp = file => path.join(work, file)
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function save(file, text) {
    const target = temp(file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
    return target
}
function run(exe, args, input = '', reject = '') {
    const r = spawnSync(exe, args, { input, timeout: 90000, windowsHide: true, maxBuffer: 16 << 20 })
    if (r.error) throw r.error
    const log = (r.stdout.toString() + r.stderr.toString()).trim().replaceAll('\r\n', '\n')
    assert.equal(r.signal, null, log)
    assert.ok(reject ? r.status > 0 && log.includes(reject) : r.status === 0, args.join(' ') + '\n' + log)
    return log
}
const q = (...args) => run(tool, args)
const fail = (code, ...args) => run(tool, args, '', code)

function packages() {
    const repo = temp('仓库')
    const graph = temp('原/包/依赖.lock')
    const lock = temp('原/契墨.lock')
    for (const name of ['原', '副本', '错配', '撤回后']) {
        save(name + '/契墨.json', '{"入口":"主程序.qm"}')
        save(name + '/主程序.qm', '引入 “@报价”\n输出（报价（80））\n')
    }
    const price = save('报价.qm', '引入 “@取整”\n函数 报价（数：整数） → 整数 { 返回 限额（数，0，50） }\n')
    q('入库', '扩展/取整.qm', '1.0.0', repo, '本地验收')
    q('入库', price, '1.0.0', repo, '本地验收', '取整@^1.0.0')
    q('取包', temp('原'), repo, '报价@~1.0.0')
    fail('E401', '核包', temp('原'))
    const report = JSON.parse(q('锁定', temp('原'), '--json'))
    assert.equal(report.graphSHA256, digest(graph))
    assert.equal(report.lockSHA256, digest(lock))
    assert.equal(Object.keys(report.packages).length, 2)
    assert.equal(q('运行', temp('原')), '50')
    q('入库', '扩展/取整.qm', '1.1.0', repo, '本地验收')
    fs.copyFileSync(lock, temp('副本/契墨.lock'))
    q('复装', temp('副本'), repo, graph)
    const restored = JSON.parse(q('核包', temp('副本'), '--json'))
    assert.deepEqual(restored, {...report, action: '核包'})
    assert.equal(q('运行', temp('副本')), '50')
    fs.copyFileSync(lock, temp('错配/契墨.lock'))
    const other = save('另一份.lock', fs.readFileSync(graph, 'utf8') + '\n')
    fail('E401', '复装', temp('错配'), repo, other)
    assert.ok(!fs.existsSync(temp('错配/包')))
    save('副本/主程序.qm', '输出（1）')
    const stale = JSON.parse(fail('E401', '核包', temp('副本'), '--json'))
    assert.equal(stale.diagnostics[0].code, 'E401')
    fs.appendFileSync(temp('原/包/取整.qm'), '\n# 编辑已锁定的包\n')
    fail('E401', '检查', temp('原'))
    fail('E401', '核包', temp('原'))
    q('撤回', repo, '取整@1.0.0')
    fail('E401', '复装', temp('撤回后'), repo, graph)
    assert.ok(!fs.existsSync(temp('撤回后/包')))
    console.log('通过  传递依赖、复装、锁定项变更、源码变更、撤回')
}

function debug() {
    for (const dir of ['甲', '乙']) {
        save('调试/' + dir + '/同名.qm', '函数 计算（数：整数） → 整数 {\n    返回 数 + 1\n}\n')
    }
    save('调试/主程序.qm', '引入 “甲/同名.qm” 为 甲\n引入 “乙/同名.qm” 为 乙\n输出（甲.计算（10），乙.计算（20））\n')
    const cmd = ['调试', temp('调试'), '--断点']
    fail('E314', ...cmd, '同名.qm:2')
    fail('E314', ...cmd, '乙/同名.qm:10')
    const log = run(tool, [...cmd, '乙/同名.qm:2'], '查看 数\n栈\n继续\n')
    for (const word of ['乙/同名.qm:2', '数：整数 = 20', '主程序.qm:3', '11 21']) assert.ok(log.includes(word), log)
    console.log('通过  断点消歧、局部变量与调用栈')
}

function languageServer() {
    const frames = []
    const send = (method, params, id) => {
        const raw = JSON.stringify({jsonrpc:'2.0', method, params, id})
        frames.push('Content-Length: ' + Buffer.byteLength(raw) + '\r\n\r\n' + raw)
    }
    const uri = pathToFileURL(temp('编辑文稿.qm')).href
    const text = '函数 求值（） → 整数 {\r\n    令 词 = “🙂}” # {\r\n    返回 2\r\n}\r\n'
    const change = (version, contentChanges) => send('textDocument/didChange', {textDocument:{uri, version}, contentChanges})
    const edit = (line, from, to, text) => ({range:{start:{line,character:from},end:{line,character:to}},text})
    send('initialize', {capabilities:{}}, 1)
    send('initialized', {})
    send('textDocument/didOpen', {textDocument:{uri, languageId:'qimo',version:1,text}})
    const other = pathToFileURL(temp('第二份文稿.qm')).href
    send('textDocument/didOpen', {textDocument:{uri:other, languageId:'qimo',version:11,text:text.replace('求值','求和')}})
    send('workspace/symbol', {query:'求'}, 2)
    send('textDocument/didClose',{textDocument:{uri:other}})
    send('textDocument/foldingRange', {textDocument:{uri}}, 3)
    const at = text.split('\r\n')[1].indexOf('🙂')
    change(2,[edit(1,at+1,at+1,'a')])
    change(3,[{text},edit(1,at,at+2,'字'),edit(0,3,5,'新名')])
    send('workspace/symbol',{query:'新名'},4)
    change(4,[edit(22,0,0,'#')])
    change(5,[{text:'函数 错行（） → 整数 { 返回 丢失 }'}])
    send('workspace/symbol',{query:'新名'},5)
    change(6,[{text}])
    send('textDocument/didClose',{textDocument:{uri}})
    send('workspace/symbol',{query:''},6)
    send('shutdown',{},7)
    send('exit',{})
    const r = spawnSync(tool, ['语言服务'], {input:frames.join(''), timeout:30000,windowsHide:true})
    assert.equal(r.status,0,String(r.stderr))
    let data = r.stdout
    const replies = new Map(), diagnostics = new Map()
    while (data.length) {
        const end = data.indexOf('\r\n\r\n')
        assert.ok(end > 0)
        const n = Number(data.subarray(0,end).toString().match(/Content-Length:\s*(\d+)/i)[1])
        const msg = JSON.parse(data.subarray(end+4,end+4+n))
        data = data.subarray(end+4+n)
        assert.ok(!msg.error,JSON.stringify(msg))
        if ('id' in msg) replies.set(msg.id,msg.result)
        else if (msg.method === 'textDocument/publishDiagnostics') diagnostics.set(msg.params.version,msg.params.diagnostics)
    }
    for (const version of [1,3,6]) assert.deepEqual(diagnostics.get(version),[])
    for (const version of [2,4,5]) assert.ok(diagnostics.get(version)?.length, '应当报告错误的版本 ' + version)
    assert.ok(replies.get(1).capabilities.workspaceSymbolProvider)
    assert.deepEqual(replies.get(2).map(item => item.name).sort(), ['求值','求和'].sort())
    assert.equal(replies.get(2).find(item => item.name === '求和').location.uri,other)
    assert.deepEqual(replies.get(3),[{startLine:0,endLine:2}])
    assert.equal(replies.get(4)[0].name,'新名')
    assert.deepEqual(replies.get(5),[])
    assert.deepEqual(replies.get(6),[])
    assert.equal(replies.get(7),null)
    console.log('通过  语言服务、UTF-16、CRLF、折叠、符号与错误恢复')
}

function targets() {
    const cases = ['docs/借书.qm', '示例/小书房', '示例/算法/两数之和.qm',
        '示例/算法/最长无重复.qm', '示例/算法/括号匹配.qm', '扩展/有序查找.qm']
    const runner = "const {WASI}=require('node:wasi');const w=new WASI({version:'preview1'});" +
        "const mod=new WebAssembly.Module(require('node:fs').readFileSync(process.argv[1]));" +
        "process.exitCode=w.start(new WebAssembly.Instance(mod,{wasi_snapshot_preview1:w.wasiImport}))"
    for (const [i,src] of cases.entries()) {
        for (const test of [false,true]) {
            const file = temp('程序' + i + test + '.wasm')
            const native = test ? q('测试',src).replace(/\s*测试完成$/, '') : q('运行',src)
            q('网编',src,file,...(test ? ['--测试'] : []))
            const actual = run(process.execPath, ['--no-warnings','-e',runner,file])
            assert.equal(actual,native,src + ' 跨目标输出不同\n' + actual + '\n' + native)
        }
    }
    fail('E305','网编','示例/借墨',temp('不可网编.wasm'))
    assert.ok(!fs.existsSync(temp('不可网编.wasm')))
    console.log('通过  12 对原生与 WASI 实际输出、桌面专属权限拒绝')
}

function delivery() {
    assert.match(fail('E301','测试','示例/反例.qm'),/重放/)
    assert.match(q('巡检','示例/小书房','--严查','--托管','--严约','示例/小书房/借期.qmc','--沙箱'),/沙箱测试通过/)
    assert.match(q('覆盖','示例/小书房','--全判表','--至少','100','--沙箱'),/100%/)
    const pkg = temp('借墨.zip')
    q('打包','示例/借墨',pkg,'--窗口','--严查')
    assert.match(q('核卷',pkg,'--源码','示例/借墨'),/核卷通过/)
    const report = q('变更','示例/小书房/原案.qm','示例/小书房','借期','--明细','示例/小书房/借阅.csv','--严约','示例/小书房/借期.qmc')
    assert.ok(report.includes('J002') && report.includes('结果变化 1 条'),report)
    console.log('通过  契约反例、沙箱、判表覆盖、约定变更与打包核卷')
}

function differential() {
    const source = fs.readFileSync('示例/算法/最长无重复.qm','utf8').split('\n输出（')[0]
    const inputs = ['']
    for (let i = 0; i < inputs.length; i++) {
        if ([...inputs[i]].length < 6) for (const ch of ['a','契','🙂']) inputs.push(inputs[i]+ch)
    }
    const checks = inputs.map(input => {
        const chars = [...input]
        let best = 0
        for (let i = 0; i < chars.length; i++) {
            for (let j = i+1; j <= chars.length; j++) {
                if (new Set(chars.slice(i,j)).size === j-i) best = Math.max(best,j-i)
            }
        }
        return '断言 最长无重复（“' + input + '”） == ' + best
    })
    const cases = []
    for (let i = 0; i < checks.length; i += 64) {
        cases.push('测试 “穷举' + i + '” {\n' + checks.slice(i,i+64).join('\n') + '\n}')
    }
    const log = q('测试',save('差分.qm',source+'\n'+cases.join('\n')))
    assert.equal((log.match(/通过\s+穷举/g)||[]).length,cases.length)
    console.log('通过  滑动窗口与穷举子串对照',inputs.length)
}

function samples() {
    const entries = []
    for (const f of fs.readdirSync('示例')) {
        const file = path.join('示例',f)
        if (f.endsWith('.qm') || fs.existsSync(path.join(file,'契墨.json'))) entries.push(file)
        if (['算法','规则审稿'].includes(f)) {
            for (const sub of fs.readdirSync(file)) if (sub.endsWith('.qm')) entries.push(path.join(file,sub))
        }
    }
    entries.push(path.join('docs','借书.qm'))
    for (const file of fs.readdirSync('扩展')) if (file.endsWith('.qm')) entries.push(path.join('扩展',file))
    assert.ok(entries.length >= 62)
    let tested = 0
    for (const [i,src] of entries.entries()) {
        const exe = temp('样例' + i + '.exe')
        q('检查',src)
        q('构建',src,exe)
        assert.ok(fs.statSync(exe).size > 0)
        if (src.includes('规则审稿') || src.endsWith('反例.qm')) continue
        assert.match(q('测试',src),/测试完成/)
        tested++
    }
    console.log('通过  文档、示例和扩展构建',entries.length,'正常测试',tested)
}

async function incremental(count,inline = false) {
    const dest = file => temp((inline ? '内联' : '') + file)
    const folder = temp(inline ? '内联 项目' : '增量 项目')
    const main = []
    const perFile = 10
    function moduleText(i,delta) {
        let code = ''
        for (let j = 0; j < perFile; ++j) {
            const index = i*perFile+j
            code += '函数 算' + index + '（值：整数） → 整数 {\n    ' + (inline ? '返回 值 + ' + (index+delta) : '令 项 = [值，' + (index+delta) + ']\n    返回 项[0] + 项[1]') + '\n}\n'
        }
        save(path.basename(folder) + '/库' + i + '.qm',code)
    }
    for (let i = 0; i < count; ++i) {
        moduleText(i,0)
        main.push('引入 “库' + i + '.qm”')
    }
    main.push('令 可变 总额 = 0')
    const n = count * perFile
    for (let i = 0; i < n; ++i) main.push('总额 = 总额 + 算' + i + '（1）')
    main.push('输出（总额）')
    save(path.basename(folder) + '/主程序.qm',main.join('\n') + '\n')
    const opts = ['连编',folder,'--json']
    const child = spawn(tool, opts, {windowsHide:true,timeout:180000,stdio:['pipe','pipe','inherit']})
    const exited = new Promise((resolve,reject) => {
        child.on('close',resolve)
        child.on('error',reject)
    })
    const responses = createInterface({input:child.stdout})[Symbol.asyncIterator]()
    async function request(line) {
        child.stdin.write(line + '\n')
        const reply = await responses.next()
        assert.ok(!reply.done,line)
        const log = JSON.parse(reply.value)
        assert.ok(log.ok,JSON.stringify(log))
        return log
    }
    try {
        const original = await request('构建 ' + dest('首次.exe'))
        const repeat = await request('检查')
        assert.ok(repeat.sameInputs && repeat.compiled === 0)
        assert.equal(run(dest('首次.exe'),[]),String(n*(n+1)/2))
        moduleText(count-1,1)
        const changed = await request('构建 ' + dest('修改.exe'))
        assert.ok(!changed.sameInputs && changed.compiled > 0 && (inline || changed.reused > 0),JSON.stringify(changed))
        assert.notEqual(original.sha256,changed.sha256)
        assert.equal(run(dest('修改.exe'),[]),String(n*(n+1)/2 + perFile))
        q('构建',folder,dest('独立.exe'))
        assert.equal(digest(dest('独立.exe')),digest(dest('修改.exe')))
        child.stdin.end('退出\n')
        assert.equal(await exited,0)
        console.log('通过  模块',count,'函数',n,'修改后复用',changed.reused,'重编',changed.compiled)
    } finally {
        if (child.exitCode === null) child.kill()
        await exited
    }
    const log = run(tool,opts,'构建 ' + dest('首次.exe') + '\n检查\n退出\n','E320')
    assert.ok(JSON.parse(log.split('\n').at(-1)).ok)
}

async function main() {
    packages()
    debug()
    languageServer()
    targets()
    differential()
    delivery()
    await incremental(3,true)
    await incremental(mode === '--stress' ? 1000 : 20)
    samples()
}
main().catch(error => { console.error(error); process.exitCode = 1 })
