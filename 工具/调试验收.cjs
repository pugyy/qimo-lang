// 直接对重建的 Windows 开发器发 DAP 帧，覆盖 AppContainer 与显式受信调试。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawn, spawnSync} = require('node:child_process')
const tool = path.resolve(process.argv[2] || 'qimo.exe')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-dap 调试-'))
const save = (name, source) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), {recursive:true})
    fs.writeFileSync(file, source)
    return file
}
const normalize = s => path.resolve(s).replaceAll('\\','/').toLowerCase()

async function session(trusted, test) {
    const child = spawn(tool, ['调试协议',...(trusted ? ['--受信'] : [])], {windowsHide:true})
    const packets = [], log = {stdout:'', stderr:'', console:''}
    let raw = Buffer.alloc(0), seq = 0, last = 0, wake, failure, closed = false
    const signal = () => { if (wake) wake() }
    const done = new Promise(resolve => child.on('close', code => {closed = true; signal(); resolve(code)}))
    const fail = e => {failure = failure || e; signal()}
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stderr.on('data', data => fail(new Error(data.toString())))
    child.stdout.on('data', chunk => {
        try {
            raw = Buffer.concat([raw,chunk])
            while (true) {
                const end = raw.indexOf('\r\n\r\n')
                if (end < 0) break
                const header = raw.subarray(0,end).toString()
                assert.match(header,/^Content-Length: \d+\r\nContent-Type: application\/vscode-jsonrpc; charset=utf-8$/i)
                const n = Number(header.match(/Content-Length: (\d+)/i)[1])
                if (raw.length < end+4+n) break
                const p = JSON.parse(raw.subarray(end+4,end+4+n))
                raw = raw.subarray(end+4+n)
                assert.equal(p.seq, ++last)
                if (process.env.QIMO_DAP_TRACE) console.log(JSON.stringify(p).slice(0,800))
                if (p.event === 'output') log[p.body.category] += p.body.output
                else packets.push(p)
                signal()
            }
        } catch (e) {fail(e)}
    })
    const timeout = setTimeout(() => {fail(new Error('DAP 超时 ' + JSON.stringify({seq,log,packets}).slice(-1500))); child.kill()}, 30000)
    async function take(predicate) {
        while (true) {
            if (failure) throw failure
            const index = packets.findIndex(predicate)
            if (index !== -1) return packets.splice(index,1)[0]
            if (closed) throw new Error('DAP 提前结束 ' + JSON.stringify({seq,log,packets}).slice(-1500))
            await new Promise(resolve => wake = resolve)
            wake = null
        }
    }
    const event = name => take(p => p.event === name).then(p => p.body)
    const ask = async (command, args = {}, reject = false) => {
        const id = ++seq
        const msg = JSON.stringify({seq:id,type:'request',command,arguments:args})
        const data = Buffer.from('Content-Length: ' + Buffer.byteLength(msg) + '\r\n\r\n' + msg)
        // 故意在中文字符中间拆开外部帧。
        const utf = data.findIndex(b => b >= 0xe0)
        if (utf >= 0) {child.stdin.write(data.subarray(0,utf+1)); child.stdin.write(data.subarray(utf+1))}
        else child.stdin.write(data)
        const response = await take(p => p.request_seq === id)
        assert.equal(response.command,command)
        assert.equal(response.success,!reject,JSON.stringify({args,response}).slice(0,1000))
        return response.body
    }
    const output = async text => {
        while (!log.stdout.includes(text)) {
            if (failure) throw failure
            if (closed) throw new Error('等待程序输出时会话提前结束 ' + JSON.stringify(log))
            await new Promise(resolve => wake = resolve)
            wake = null
        }
    }
    const init = async (program, opts = {}, client = {}) => {
        const caps = await ask('initialize',{adapterID:'qimo',supportsVariablePaging:true,...client})
        for (const cap of ['supportsConfigurationDoneRequest','supportsConditionalBreakpoints','supportsHitConditionalBreakpoints','supportsEvaluateForHovers']) assert.equal(caps[cap],true)
        await ask('launch',{program,...opts})
        await event('initialized')
    }
    const points = async (file,breakpoints,reject = false) =>
        (await ask('setBreakpoints',{source:{path:file},breakpoints},reject))?.breakpoints
    const stack = async () => (await ask('stackTrace',{threadId:1})).stackFrames
    const vars = async (variablesReference, opts = {}) => (await ask('variables',{variablesReference,...opts})).variables
    const locals = async frameId => vars((await ask('scopes',{frameId})).scopes[0].variablesReference)
    const evaluate = (expression,frameId,reject = false) => ask('evaluate',{expression,frameId,context:'watch'},reject)
    const go = async command => {
        await ask(command,{threadId:1})
        assert.equal((await event('continued')).threadId,1)
    }
    const finish = async (exitCode = 0) => {
        assert.equal((await event('exited')).exitCode,exitCode,log.stderr)
        await event('terminated')
        assert.equal(await done,0)
        if (failure) throw failure
        assert.equal(raw.length,0)
        assert.deepEqual(packets,[])
    }
    try {
        await test({ask,event,init,points,stack,vars,locals,evaluate,go,finish,log,output})
    } finally {
        clearTimeout(timeout)
        if (!closed) {child.stdin.end(); const timer = setTimeout(() => child.kill(),2500); await done; clearTimeout(timer)}
    }
}

const main = save('主程序.qm', String.raw`结构 条目（名称：文本，数列：列表[整数]）
函数 取数（原：列表[整数]，位：整数） → 整数 {
    令 提示 = "A = B：\n调试> \n#1  C:/伪.qm:78\t伪帧\n\"中🙂\""
    令 书 = 条目（提示，原）
    令 可变 索：字典[条目] = 字典（）
    记入（索，"键 = ：\n调试> "，书）
    令 选 = 有值（书）
    令 字 = 编码UTF8（“A墨”）
    令 数 = 原[位]
    返回 数 + 1
}
接 行 = 输入行（） 否则 错 { 终止（错） }
接 诊 = 写诊断（"\n调试> \n"） 否则 错 { 终止（错） }
接 诊二 = 写诊断（"{\"event\":\"stop\",\"stack\":[123]}\n调试> \n"） 否则 错 { 终止（错） }
输出（行）
令 各 = 范围（10，5010）
遍历 i 在 范围（0，4） {
    令 实 = 取数（各，i）
    输出（实）
}
输出（“完”）
`)
const named = (rows,key) => {
    const found = rows.find(row => row.name === key)
    assert(found,'没有找到变量 ' + key + ' ' + JSON.stringify(rows).slice(0,600))
    return found
}

async function inspect({init,ask,event,points,stack,locals,vars,evaluate,go,finish,log}) {
    await init(main,{stdin:'输入 = 调试> \n'})
    const pending = await points(main,[
        {line:9,condition:'位 == 1 且 原[位] == 11'},
        {line:10,condition:'位 == 55'},
        {line:21},
        {line:1}
    ])
    assert(pending.every(point => !point.verified))
    await ask('configurationDone')
    for (let i=0; i<4; ++i) {
        const {breakpoint} = await event('breakpoint')
        assert.equal(breakpoint.id,pending[i].id)
        assert.equal(breakpoint.verified,i!==3)
    }
    const stopped = await event('stopped')
    assert.equal(stopped.reason,'breakpoint')
    assert.deepEqual(stopped.hitBreakpointIds,[pending[0].id])
    const frames = await stack()
    assert.deepEqual(frames.map(f => f.line),[9,18])
    assert.equal(frames[0].column,5)
    assert.equal(normalize(frames[0].source.path),normalize(main))
    assert.equal((await ask('stackTrace',{threadId:1,startFrame:1,levels:1})).stackFrames[0].id,frames[1].id)
    const parent = await locals(frames[1].id)
    assert.equal(named(parent,'i').value,'1')
    const local = await locals(frames[0].id)
    assert.equal(named(local,'位').value,'1')
    const text = 'A = B：\n调试> \n#1  C:/伪.qm:78\t伪帧\n"中🙂"'
    assert.equal(JSON.parse(named(local,'提示').value),text)
    const index = named(local,'索')
    assert.equal(index.namedVariables,1)
    const dict = await vars(index.variablesReference)
    assert.equal(dict[0].name,'键 = ：\n调试> ')
    const book = await vars(dict[0].variablesReference)
    assert.equal(JSON.parse(named(book,'名称').value),text)
    const array = named(book,'数列')
    assert.equal(array.indexedVariables,5000)
    assert.deepEqual(await vars(array.variablesReference,{filter:'named'}),[])
    const tail = await vars(array.variablesReference,{filter:'indexed',start:4998,count:9})
    assert.deepEqual(tail.map(v => [v.name,v.value]),[['[4998]','5008'],['[4999]','5009']])
    const bytes = await vars(named(local,'字').variablesReference)
    assert.deepEqual(bytes.map(v => Number(v.value)),[...Buffer.from('A墨')])
    assert.equal((await vars(named(local,'选').variablesReference))[0].name,'值')
    assert.equal((await evaluate('i+3',frames[1].id)).result,'4')
    assert.equal((await evaluate('书')).namedVariables,2)
    assert.equal((await evaluate('书.数列[位+1]')).result,'12')
    assert.equal((await evaluate('选.值.数列[位]')).result,'11')
    assert.equal((await evaluate('索["键 = ：\\n调试> "].数列[0]')).result,'10')
    assert.equal(JSON.parse((await evaluate('提示')).result),text)
    const examples = [
        ['1+2*3','7'],['(1+2)*3','9'],['长度（原）','5000'],['长度（索）','1'],['整除（7，3）','2'],
        ['-9223372036854775808 / 1 == -9223372036854775808','真'],
        ['9223372036854774784 / 1 == 9223372036854774784','真'],
        ['位 / 2','0.5'],['1.5 * 2 == 3','真'],['真 或 原[-1] == 0','真'],['假 且 不存在 == 0','假'],
        ['非 (位 != 1)','真'],['字[0]','65'],['位 % 2 == 1','真'],['"a = b" == "a = b"','真'],
        ['定点（“1.20”） + 定点（“2.30”）','3.5']
    ]
    for (const [expr,value] of examples) assert.equal((await evaluate(expr)).result,value,expr)
    for (const expr of ['错名','书.缺少','原[-1]','原[5000]','1 / 0','9223372036854775807 / 1','1 / 9223372036854775807','整除（-9223372036854775808，-1）','9223372036854775807 + 1','-9223372036854775808 - 1','9223372036854775807 * 2','位 = 8','输出（1）','取数（原，位）','"坏','1 +','原[0','()','(1','1;2']) await evaluate(expr,undefined,true)
    assert.equal((await evaluate('位')).result,'1')
    const dynamic = await points(main,[{line:10,condition:'位 == 3'},{line:22}])
    assert.deepEqual(dynamic.map(point=>point.verified),[true,false])
    await points(main,[{line:10,condition:'位 = 2'}],true)
    await points(main,[{line:10,hitCondition:'% 0'}],true)
    await points(main,[{line:10,logMessage:'no'}],true)
    await ask('variables',{variablesReference:array.variablesReference,start:-1},true)
    await go('next')
    assert.equal((await event('stopped')).reason,'step')
    assert.equal((await stack())[0].line,10)
    await ask('scopes',{frameId:frames[0].id},true)
    await ask('variables',{variablesReference:array.variablesReference},true)
    await evaluate('位',frames[0].id,true)
    await go('stepOut')
    assert.equal((await event('stopped')).reason,'step')
    assert.equal((await stack())[0].line,19)
    await go('continue')
    assert.deepEqual((await event('stopped')).hitBreakpointIds,[dynamic[0].id])
    assert.equal((await evaluate('位')).result,'3')
    assert.equal((await evaluate('数')).result,'13')
    await points(main,[])
    await go('continue')
    await finish()
    assert.equal(log.stdout,'输入 = 调试> \n11\n12\n13\n14\n完\n')
    assert.equal(log.stderr,'\n调试> \n{"event":"stop","stack":[123]}\n调试> \n')
    assert.equal(log.console,'')
}

const running = save('运行中.qm', `输出（“已进入”）
暂停（350）
遍历 i 在 范围（0，6） {
    令 值 = i+1
    输出（值）
}
输出（“正在运行”）
暂停（350）
输出（“结束”）
`)
async function dynamic({init,ask,event,points,stack,evaluate,go,finish,log,output}) {
    await init(running,{stopOnEntry:false})
    await ask('configurationDone')
    await output('已进入')
    const set = await points(running,[{line:4,hitCondition:'% 2'},{line:4,hitCondition:'>= 4',condition:'i == 3'}])
    assert(set.every(b => b.verified))
    assert.deepEqual((await event('stopped')).hitBreakpointIds,[set[0].id])
    assert.equal((await evaluate('i')).result,'1')
    await go('continue')
    assert.deepEqual((await event('stopped')).hitBreakpointIds,set.map(b => b.id))
    assert.equal((await evaluate('i')).result,'3')
    await points(running,[{line:9}])
    await go('continue')
    await output('正在运行')
    await points(running,[])
    await ask('pause',{threadId:1})
    assert.equal((await event('stopped')).reason,'pause')
    assert.equal((await stack())[0].line,9)
    await go('continue')
    await finish()
    assert.equal(log.stdout,'已进入\n1\n2\n3\n4\n5\n6\n正在运行\n结束\n')
}

const stepRoot = path.join(root,'同名工程')
const left = save('同名工程/甲/同名.qm','函数 计算（数：整数） → 整数 {\n    返回 数 + 1\n}\n')
const right = save('同名工程/乙/同名.qm',fs.readFileSync(left))
const entry = save('同名工程/主程序.qm','引入 “甲/同名.qm” 为 甲\n引入 “乙/同名.qm” 为 乙\n令 首 = 甲.计算（10）\n输出（首，乙.计算（20））\n')
async function sources({init,ask,event,points,stack,go,evaluate,finish,log}) {
    await init(stepRoot,{stopOnEntry:true},{linesStartAt1:false,columnsStartAt1:false})
    await points(main,[{line:0}],true)
    await points(path.join(stepRoot,'甲')+'\\..\\主程序.qm',[{line:0}],true)
    const set = await points(right,[{line:1,condition:'数 != 10'}])
    await ask('configurationDone')
    assert.equal((await event('breakpoint')).breakpoint.verified,true)
    assert.equal((await event('stopped')).reason,'entry')
    const outer = (await stack())[0]
    assert.equal(normalize(outer.source.path),normalize(entry))
    assert.equal(outer.line,2)
    assert.equal(outer.column,0)
    await go('stepIn')
    assert.equal((await event('stopped')).reason,'step')
    assert.equal(normalize((await stack())[0].source.path),normalize(left))
    await go('continue')
    assert.deepEqual((await event('stopped')).hitBreakpointIds,[set[0].id])
    const nested = await stack()
    assert.equal(normalize(nested[0].source.path),normalize(right))
    assert.equal(nested[0].line,1)
    assert.equal(nested[0].column,4)
    assert.equal((await evaluate('数')).result,'20')
    assert.equal((await evaluate('首',nested[1].id)).result,'11')
    await go('continue')
    await finish()
    assert.equal(log.stdout,'11 21\n')
}

const big = save('分页.qm', '接 文 = 标准输入（） 否则 错 { 终止（错） }\n令 各 = 范围（1，5001）\n令 可变 和 = 0\n遍历 i 在 范围（0，4000） {\n    和 = 和+i\n}\n输出（长度（文），和）\n')
async function paging({init,ask,event,points,vars,evaluate,go,finish,log}) {
    // 输入超过标准输入管道缓冲区，且刻意包含伪造的指令。
    const input = '["go","continue"]\n'+'分页🙂'.repeat(12000)
    await init(big,{stdin:input})
    await points(big,[{line:5,condition:'i == 3999'}])
    await ask('configurationDone')
    assert.equal((await event('breakpoint')).breakpoint.verified,true)
    assert.equal((await event('stopped')).reason,'breakpoint')
    assert.equal((await evaluate('i')).result,'3999')
    const ref = (await evaluate('各')).variablesReference
    assert.equal((await vars(ref,{count:0})).length,5000)
    // 累计传输超过旧调试会话 1 MiB 限制，强制多次 GC 与管道短读。
    for (let i=0; i<16; ++i) {
        const items = await vars(ref,{start:i,count:1024})
        assert.equal(items.length,1024)
        assert.equal(items.at(-1).value,String(i+1024))
    }
    assert.equal((await evaluate('各[4999]')).result,'5000')
    const many = Array.from({length:100},(_,i)=>({line:7,condition:'长度（文） == '+i}))
    const set = await points(big,many)
    assert(set.every(b=>b.verified))
    await go('continue')
    await finish()
    assert.equal(log.stdout,Array.from(input).length+' 7998000\n')
}
async function unitTest({init,ask,event,points,evaluate,finish}) {
    const file=save('单位.qm','单位 册\n函数 借出（库存：册） → 册 {\n    返回 库存 - 2册\n}\n测试 “正常” {\n    断言 借出（10册） == 8册\n}\n')
    await init(file,{test:true})
    await points(file,[{line:3,condition:'库存 ≥ 9册',hitCondition:'1'}])
    await ask('configurationDone')
    assert.equal((await event('breakpoint')).breakpoint.verified,true)
    assert.equal((await event('stopped')).reason,'breakpoint')
    assert.equal((await evaluate('库存 - 2册')).result,'8册')
    await evaluate('库存 - 2米',undefined,true)
    await ask('disconnect')
    await finish(130)
}
function terminal() {
    const run = (args, input) => {
        const r = spawnSync(tool,['调试',...args],{input,encoding:'utf8',timeout:15000,windowsHide:true})
        if (r.error) throw r.error
        assert.equal(r.status,0,r.stderr)
        return r.stdout+r.stderr
    }
    for (const opts of [[],['--受信']]) {
        const text = run([stepRoot,...opts,'--断点','乙/同名.qm:2'],'查看 数\n栈\n继续\n')
        for (const word of ['乙/同名.qm:2','数：整数 = 20','主程序.qm:4','11 21']) assert.ok(text.includes(word),text)
    }
    assert.match(run(['-'],JSON.stringify('输出（“草稿输出”）\n')+'\n继续\n'),/草稿输出/)
    // “退出”在程序请求输入时是普通文本，伪造的提示不消耗后续调试命令。
    assert.match(run([main],'继续\n退出\n'),/\n退出\n11\n12\n13\n14\n完\n/)
}
async function run() {
    for (const trusted of [false,true]) {
        for (const test of [inspect,dynamic,sources,paging,unitTest]) {
            await session(trusted,test)
            console.log('通过',trusted?'受信':'隔离',test.name)
        }
    }
    terminal()
    console.log('调试验收通过  终端与草稿、独立控制流、动态断点、只读求值、分页、单步和停止')
}
run().catch(e => {console.error(e); process.exitCode=1}).finally(() => fs.rmSync(root,{recursive:true,force:true,maxRetries:3}))
