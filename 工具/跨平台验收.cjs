// 三个主机和 Windows 自举工具运行相同的源码、输入、期望与负例。只需 Node 内置模块。
'use strict'
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tool = path.resolve(process.argv[2] || 'qimo.exe')
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-platform-'))
const file = x => path.join(temp,x)
const digest = b => createHash('sha256').update(b).digest('hex')
function run(args, expected='', input='') {
    const r = spawnSync(tool, args, {timeout:95000, windowsHide:true, input, encoding:'utf8',maxBuffer:16<<20})
    if (r.error) throw r.error
    const out = (r.stdout+r.stderr).replaceAll('\r\n','\n').trim()
    assert.equal(r.signal,null,out)
    assert.ok(expected ? r.status!==0 && out.includes(expected) : r.status===0, args.join(' ')+'\n'+out.slice(0,1400))
    return out
}
function material(name,text) {
    const p=file(name)
    fs.mkdirSync(path.dirname(p),{recursive:true})
    fs.writeFileSync(p,text,{flag:'wx'})
    return p
}
function projectIcon(){
    const dir='图标 工程𠮷'
    const icon=fs.readFileSync('内核/契墨印.ico')
    const main=material(dir+'/代码/账单.qm','')
    material(dir+'/契墨.json','{"名称":"账单","入口":"代码/账单.qm","附带":[]}\n')
    const name='图/书架 𠮷.ICO'
    const target=material(dir+'/'+name,icon)
    const project=file(dir)
    const setIcon=n=>fs.writeFileSync(main,'# 只有铭牌里的图标是依赖\n铭牌 “书架” 版本 “1.0.0” 图标 “'+n+'”\n权限（终端）\n输出（“已读”）\n')
    setIcon(name)
    const valid=()=>assert.equal(JSON.parse(run(['检查',project,'--json'])).ok,true)
    const reject=()=>{
        const error=JSON.parse(run(['检查',project,'--json'],'E402'))
        assert.equal(error.ok,false)
        assert.equal(error.diagnostics[0].code,'E402')
    }
    valid()
    assert.equal(run(['运行',project]),'已读')
    assert.equal(JSON.parse(run(['中间码',project,'--json'])).schema,'qimo/ir/2')
    for(const data of [Buffer.alloc(0),icon.subarray(0,21),Buffer.alloc(122),Buffer.alloc((2<<20)+1)]){
        fs.writeFileSync(target,data)
        reject()
    }
    fs.writeFileSync(target,icon)
    valid()
    for(const n of ['图/缺失.ico','../不可用.ico','图/书架.png','图/CON.ico']){setIcon(n);reject()}
    fs.writeFileSync(main,'# 铭牌 “书架” 版本 “1.0.0” 图标 “不存在.ico”\n输出（“铭牌 图标 不存在.ico”）\n')
    valid()
    console.log('通过  入口铭牌、嵌套路径、图标快照、损坏及缺失诊断，忽略注释与字面量')
}
// 独立按路费和跳数各做一次 Floyd–Warshall，不复用示例的堆或路径选择逻辑。
function routeProof(){
    const root='示例/配送选路/'
    for(const name of ['契墨.json','契墨.lock','选路.qm',...fs.readdirSync(root+'包').map(x=>'包/'+x)]){
        material('路径对照/'+name,fs.readFileSync(root+name))
    }
    material('路径对照/主程序.qm',`引入 “选路.qm”
引入 “@按序排序”
权限（终端）
结构 问路（网：列表[列表[路段]]，起：整数，止：整数）
接 输入 = 标准输入（） 否则 错 { 终止（错） }
接 各 = 解码（输入，列表[问路]） 否则 错 { 终止（错） }
遍历 问 在 各 {
    分辨 最低运费（问.网，问.起，问.止） {
        成功（值） → { 输出（JSON（值）） }
        失败（错） → { 输出（JSON（错）） }
    }
}
`)
    let state = 20261228
    const next = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 9) % n
    const list = (n,f) => Array.from({length:n},(_,i)=>f(i))
    const queries = [], oracle=[]
    for(let i=0; i<28; i++) {
        const n = 1+i%7
        const edges = list(n,a => list(next(n+1),()=>({到站:next(n),分值:next(7)})))
        if (i%3===0) edges[0].push({到站:0,分值:0})
        if (i%4===0) edges[n-1].push({到站:0,分值:7},{到站:0,分值:3})
        const dist=list(n,a=>list(n,b=>a===b?0:Infinity))
        const hops=dist.map(row=>row.slice())
        const least=dist.map(row=>row.slice())
        for(let a=0;a<n;a++) for (const {到站:b,分值:x} of edges[a]) {
            dist[a][b]=least[a][b]=Math.min(dist[a][b],x)
            hops[a][b]=Math.min(hops[a][b],1)
        }
        for(const costs of [dist,hops]) for(let k=0;k<n;k++)for(let a=0;a<n;a++)for(let b=0;b<n;b++) {
            costs[a][b]=Math.min(costs[a][b],costs[a][k]+costs[k][b])
        }
        for(let a=0;a<n;a++)for(let b=0;b<n;b++) {
            queries.push({网:edges,起:a,止:b})
            oracle.push({cost:dist[a][b],hops:hops[a][b],least})
        }
    }
    const lines=run(['运行',file('路径对照')],'',JSON.stringify(queries)).split('\n')
    assert.equal(lines.length,queries.length)
    let count=0
    for(let i=0;i<lines.length;i++) {
        const got=JSON.parse(lines[i]), {cost,hops,least}=oracle[i], {起,止}=queries[i]
        if(cost===Infinity){assert.equal(got,'终点不可达');continue}
        assert.equal(got.运费分,cost)
        assert.equal(got.最少段数,hops)
        assert.equal(got.途经[0],起)
        assert.equal(got.途经.at(-1),止)
        assert.equal(new Set(got.途经).size,got.途经.length)
        let sum=0
        for(let j=1;j<got.途经.length;j++)sum+=least[got.途经[j-1]][got.途经[j]]
        assert.equal(sum,cost)
        count++
    }
    assert.equal(lines.length,560)
    assert.equal(count,425)
    console.log('通过  28 张有向图的 560 对起终点、费用、段数、路径连通性和无环约束')
}
function catalog(){
    const rows=[]
    for(const name of fs.readdirSync('示例')){
        const p='示例/'+name
        if(name.endsWith('.qm')||fs.existsSync(p+'/契墨.json'))rows.push(p)
        if(['算法','规则审稿'].includes(name))for(const sub of fs.readdirSync(p))if(sub.endsWith('.qm'))rows.push(p+'/'+sub)
    }
    for(const name of fs.readdirSync('扩展'))if(name.endsWith('.qm'))rows.push('扩展/'+name)
    rows.push('docs/借书.qm')
    return rows.sort()
}
// 对两路标准流分别核对。统一 Windows 换行，其他空白和最后一行是否有换行均保留。
function entryResult(p,isTest) {
    const r=spawnSync(tool,[isTest?'测试':'运行',p],{input:'',encoding:'utf8',timeout:95000,windowsHide:true,maxBuffer:16<<20})
    if(r.error)throw r.error
    const out=r.stdout.replaceAll('\r\n','\n')
    const err=r.stderr.replaceAll('\r\n','\n')
    const log=p+'\n'+out.slice(0,700)+'\n'+err.slice(0,700)
    assert.equal(r.signal,null,log)
    if(isTest&&p.endsWith('/反例.qm')){
        assert.ok(r.status>0&&/E301/.test(out+err),log)
        return {failure:'E301'}
    }
    assert.equal(r.status,0,log)
    if(isTest)assert.match(out,/测试完成\n$/,log)
    if(!isTest&&p==='示例/配送选路'){
        assert.equal(out,'总仓 → 丙店 75分 直送已是最低价\n总仓 → 南站 → 甲店 300分 直送980分，多走1段省680分\n总仓 → 北站 → 乙店 300分 直送435分，多走1段省135分\n')
        assert.equal(err,'')
    }
    if(!isTest&&p==='示例/回收压力.qm'){
        // 运行库和堆布局不同，检查业务结果与计数器的格式，把测量值单独保留。
        assert.match(out,/^1088890\n\d+ \d+ \d+\n$/,log)
        return {stdoutSHA256:digest('1088890\n'),stderrSHA256:digest(err),heap:out.trim().split('\n')[1]}
    }
    return {stdoutSHA256:digest(out),stderrSHA256:digest(err)}
}
function verifyCatalog(ruleProof) {
    const rows = []
    let built=0, excluded=0, tested=0
    for (const [n,p] of catalog().entries()) {
        const check=JSON.parse(run(['目标',p,'--json']))
        for(const isTest of [false,true]){
            if(isTest&&p.includes('/规则审稿/')) continue // 只有规则声明，没有测试入口
            const name = isTest?'tests':'main'
            const cfg=check[name]
            const args=['网编',p,file(n+name+'.wasm'),...(isTest?['--测试']:[])]
            for(const k of ['memoryBoxPermissionsOK','appContainerPermissionsOK','wasiPermissionsOK'])assert.equal(typeof cfg[k],'boolean')
            const item={source:p,entry:name,permissions:cfg.permissions,memoryBoxPermissionsOK:cfg.memoryBoxPermissionsOK,appContainerPermissionsOK:cfg.appContainerPermissionsOK}
            const r=spawnSync(tool,args,{timeout:95000,encoding:'utf8',windowsHide:true})
            if (r.error) throw r.error
            const log=r.stdout+r.stderr
            if(r.status!==0){
                assert.ok(!r.signal&&log.includes('E305'),p+' '+name+'\n'+log)
                assert.ok(cfg.advice.length>0)
                assert.ok(!cfg.wasiPermissionsOK,p+' '+name+' 意外失去 WASI 支持\n'+log)
                item.unavailable=log.trim().split('\n')[0]
                excluded++
            }else{
                assert.ok(cfg.wasiPermissionsOK,p)
                const b=fs.readFileSync(args[2])
                assert.ok(WebAssembly.validate(b),p)
                const imports=WebAssembly.Module.imports(new WebAssembly.Module(b))
                assert.deepEqual(imports,['fd_write','fd_read','proc_exit','args_sizes_get','args_get','random_get'].map(name=>({module:'wasi_snapshot_preview1',name,kind:'function'})),p)
                item.wasmSHA256=digest(b)
                built++
                Object.assign(item,entryResult(p,isTest))
                if(isTest&&!item.failure)tested++
            }
            rows.push(item)
        }
    }
    const result={schema:'qimo/platform/2',built,excluded,tested,ruleProof,rows}
    if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(result,null,2)+'\n',{flag:'wx'})
    assert.ok(built>=102&&tested>=54,'可用入口明显减少')
    console.log('目标核对',built,'个 WASI 入口已编译并执行，',tested,'份测试完成，',excluded,'个入口有明确平台限制')
}
function diagnostics() {
    const chinese=JSON.parse(run(['说明','--json']))
    const english=JSON.parse(run(['说明','--en','--json']))
    const catalog=JSON.parse(run(['说明','目录','--json']))
    assert.equal(catalog.schema,'qimo/reference/1')
    assert.deepEqual(catalog.items.map(x=>x.summary),JSON.parse(run(['说明','内置','--json'])))
    assert.ok(catalog.items.length>=346 && new Set(catalog.items.map(x=>x.name)).size===catalog.items.length)
    assert.match(catalog.items.find(x=>x.name==='核词页').summary,/24 条/)
    assert.ok(!catalog.items.some(x=>x.name==='调试待令'))
    // 受信入口在检查实参前拒绝。连工作台使用的内部接口也不能被普通工程调用。
    const table=fs.readFileSync('内核/标准库.qm','utf8').split('函数 工具签名（')[1]
    const hidden=[...table.matchAll(/若 名 == “([^”]+)” \{ 返回 “\d+;/gu)].map(m=>m[1])
    assert.ok(hidden.length>=16 && hidden.includes('调试待令'))
    for(const name of hidden){
        const reserved=material('诊断/受信'+name+'.qm','接 就绪 = '+name+'（） 否则 错 { 终止（错） }\n')
        const problem=JSON.parse(run(['检查',reserved,'--json'],'E305')).diagnostics[0]
        assert.equal(problem.code,'E305',name)
        assert.match(problem.message,/仅限受信工具/)
    }
    const codes=xs=>xs.map(x=>x.code).sort()
    assert.deepEqual(codes(chinese),codes(english))
    assert.ok(english.length>=41 && new Set(codes(english)).size===english.length)
    assert.ok(english.every(x=>/^[A-Z]/.test(x.title)&&x.remedy.length>16))
    const bad=material('诊断/类型错.qm','令 书：整数 = “书”\n')
    const a=JSON.parse(run(['检查',bad,'--json'],'E107'))
    const b=JSON.parse(run(['检查',bad,'--en','--json'],'E107'))
    assert.equal(b.schema,'qimo/check/1')
    assert.equal(b.ok,false)
    const x=a.diagnostics[0], y=b.diagnostics[0]
    assert.equal(y.originalMessage,x.message)
    assert.match(y.message,/Type, binding or argument mismatch/)
    assert.equal(y.line,1)
    assert.equal(y.column,8)
    assert.equal(y.file,x.file)
    // 错误说明是数据。输入中的分隔符、伪编号和冒号都不能改写结构化字段。
    const crafted=material('诊断/词值.qm','令 书 = 1 “诱饵 [E305]\x1e换行 [E110]”\n')
    const c=JSON.parse(run(['检查',crafted,'--en','--json'],'E100')).diagnostics
    assert.equal(c.length,1)
    assert.deepEqual([c[0].code,c[0].line,c[0].column],['E100',1,9])
    assert.ok(c[0].originalMessage.includes('诱饵 [E305]\x1e换行 [E110]'))
    const typed=material('诊断/结构.qm','诊断格式（2）\n终止（“E115”，“虚拟:7:8 被引用.qm”，21，17，“书名 [E305]” + 字符（30） + "断行\\n第二行 [E101]"）\n')
    const d=JSON.parse(run(['运行',typed],'E115'))
    assert.deepEqual(d,{schema:'qimo/check/1',ok:false,diagnostics:[{code:'E115',file:'虚拟:7:8 被引用.qm',
        line:21,column:17,message:'书名 [E305]\x1e断行\n第二行 [E101]'}]})
    const short=material('诊断/简单.qm','诊断格式（2）\n终止（“E205”，“本例:4:7 [E110]” + 字符（30） + “ [E302]”）\n')
    assert.deepEqual(JSON.parse(run(['运行',short],'E205')).diagnostics,[
        {code:'E205',file:'',line:0,column:0,message:'本例:4:7 [E110]\x1e [E302]'}])
    const missing=JSON.parse(run(['检查',file('诊断/无文件.qm'),'--json','--en'],'E402'))
    assert.equal(missing.diagnostics[0].code,'E402')
    const badImport=material('诊断/模块.qm','引入 “未提交.qm”\n')
    assert.equal(JSON.parse(run(['检查',badImport,'--json','--en'],'E402')).diagnostics[0].code,'E402')
    const invalid=JSON.parse(run(['检查',bad,'--other','--json','--en'],'E001'))
    assert.equal(invalid.diagnostics[0].code,'E001')
    const good=JSON.parse(run(['检查','示例/小书房','--en','--json']))
    assert.ok(good.ok&&good.sources===2&&good.rules===1)
    const lexical=material('诊断/词法.qm','输出（“未闭合）\n')
    const l=JSON.parse(run(['检查',lexical,'--en','--json'],'E101'))
    assert.equal(l.diagnostics[0].code,'E101')
    assert.equal(l.diagnostics[0].line,1)
    const many=material('诊断/多处.qm','输出（“未闭合）\r\n末尾\n\n    "\\k"\n'+'“\n'.repeat(30))
    const errors=JSON.parse(run(['检查',many,'--en','--json'],'E101')).diagnostics
    assert.equal(errors.length,24)
    assert.deepEqual(errors.slice(0,3).map(x=>[x.code,x.line,x.column]),[['E101',1,4],['E100',2,1],['E101',4,6]])
    assert.equal(errors[23].line,25)
    assert.ok(errors.every(x=>x.file.endsWith('多处.qm')&&x.originalMessage&&x.message!==x.originalMessage))
    const multi=material('诊断/多行.qm','诊断格式（2）\n核词页（"输出（“未闭合）\\n末尾\\n"，3，“虚拟:3:9 [E110]” + 字符（30） + "原\\n文.qm"）')
    const records=JSON.parse(run(['运行',multi],'E101')).diagnostics
    assert.deepEqual(records.map(x=>[x.code,x.line,x.column]),[['E101',1,4],['E100',2,1]])
    assert.ok(records.every(x=>x.file==='虚拟:3:9 [E110]\x1e原\n文.qm'))
    const legacy=material('诊断/回执.qm','接 页 = 词元页（"输出（“未闭合）\\n末尾\\n"，0） 否则 错 { 输出（JSON（错））; 退出程序（0） }\n终止（“意外成功”）\n')
    assert.equal(JSON.parse(run(['运行',legacy])),'1:4 字符串未闭合 [E101]\x1e2:1 内核保留字 末尾 [E100]')
    console.log('中英文错误编号、原文、位置、权限分析和路径诊断一致')
}

function gzip(){
    const z=require('node:zlib')
    const inputs=[Buffer.alloc(0),Buffer.alloc(66001,0x58),Buffer.from('XY'.repeat(33000)),
        Buffer.from('契墨\0🙂\n'.repeat(4100)),Buffer.from(Array.from({length:65537},(_,i)=>i%251))]
    const modes=[{level:0},{level:9},{level:6,strategy:z.constants.Z_FIXED}]
    const tests=[]
    const b64=b=>b.toString('base64')
    for(const b of inputs){
        const fingerprint=digest(b)
        for(const options of modes){
            const wire=z.gzipSync(b,options)
            tests.push('    检查包（“'+b64(wire)+'”，“'+fingerprint+'”）')
        }
        const wire=z.gzipSync(b)
        const crc=Buffer.from(wire)
        crc[crc.length-8]^=1
        for(const invalid of [crc,wire.subarray(0,-1),Buffer.concat([wire,wire])])
            tests.push('    拒绝（“'+b64(invalid)+'”）')
    }
    const src=material('互通/GZip.qm',`函数 拆包（串：文本） → 回执[字节串] {
    接 包 = Base64解码（串）
    返回 解压字节（包）
}
操作 检查包（串：文本，摘要：文本） 需要（终端） {
    接 原 = 拆包（串） 否则 错 { 终止（错） }
    断言 字节摘要（原） == 摘要
    接 压 = 压缩字节（原） 否则 错 { 终止（错） }
    输出（Base64编码（压））
}
操作 拒绝（串：文本） {
    分辨 拆包（串） {
        成功（值） → { 断言 假 }
        失败（错） → { 断言 包含（错，“GZip”） }
    }
}
`+tests.join('\n')+'\n')
    const lines=run(['运行',src]).split('\n')
    assert.equal(lines.length,inputs.length*modes.length)
    for(const [i,line] of lines.entries())
        assert.deepEqual(z.gunzipSync(Buffer.from(line,'base64')),inputs[Math.floor(i/modes.length)])
    console.log('通过  GZip 与 zlib 双向互通、重叠回溯、校验、截断和多成员拒绝')
}
function pureTasks(){
    const pure=material('闭包与任务.qm',`函数 看（数：列表[整数]） → 列表[整数] { 返回 数 }
函数 加三（数：整数） → 整数 { 返回 数+3 }
函数 核（数：整数） → 回执[整数] {
    若 数 <= 0 { 返回 失败（“数值非正”） }
    返回 成功（数）
}

令 可变 清单 = [1，2]
令 偏 = 9
令 变 = 函（数：整数） → 数 + 偏
任务组 一 {
    发起 甲 = 看（清单）
    发起 乙 = 变（3）
    清单[0] = 77
    令 已回收 = 主动回收（）
    任务组 二 {
        发起 丙 = 加三（等待（乙））
        断言 等待（丙） == 15
        发起 丁 = 核（0）
        分辨 等待（丁） { 成功（值） → { 断言 假 }；失败（错） → { 断言 错 == “数值非正” } }
    }
    令 可变 原 = 等待（甲）
    断言 原 == [1，2]
    原[1] = 44
    断言 等待（甲） == [1，2] 且 等待（乙） == 12
    发起 戊 = 核（1）
}
输出（JSON（清单），变（3））
`)
    assert.equal(run(['运行',pure]),'[77,2] 12')
    const miss=material('遗漏回执.qm',`函数 退（） → 回执[整数] { 返回 失败（“退件”） }
任务组 甲 { 发起 乙 = 退（） }
`)
    assert.match(run(['运行',miss],'E302'),/退件/)
    const effect=material('有副作用的任务.qm',`操作 有效果（） → 整数 { 输出（“已执行”）；返回 1 }
任务组 甲 { 发起 乙 = 有效果（）；输出（等待（乙）） }
`)
    run(['网编',effect,file('拒绝任务.wasm')],'E305')
    assert.ok(!fs.existsSync(file('拒绝任务.wasm')))
    assert.equal(run(['运行','示例/批次核对.qm']),'甲批合计 21件\n乙批退回 第 2 项  数量要大于零')
    assert.match(run(['测试','示例/销售汇总.qm']),/不把未付款算入合计/)
    console.log('通过  纯任务的值快照、闭包、嵌套、回收、重复等待、失败回执与副作用拒绝')
}
function countDomain(){
    const table=(n,rows)=>'规则 边界（'+Array.from({length:n},(_,i)=>'列'+i+'：整数').join('，')+'） → 整数 {\n'
        +rows.map(([a,v,r])=>'    当 '+a+'，任意'.repeat(n-1)+' 则 '+v+' 因 “'+r+'”\n').join('')+'}\n'
    // 单轴同号相减、跨零、最大 / 最小值和只改依据。十进制字符串不得经浮点数中转。
    for(const n of [1,2,8,64]){
        const old=material('宽旧'+n+'.qm',table(n,[['任意',0,'旧']]))
        const fresh=material('宽新'+n+'.qm',table(n,[['-9223372036854775808',3,'旧'],['-9223372036854775807 至 -3',0,'旧'],['-2 至 999999999',0,'新'],['1000000000 至 1000000001',1,'新'],['超过 1000000001',0,'旧']]))
        const args=['变更',old,fresh,'边界']
        const result=JSON.parse(run([...args,'--json']))
        const factor=1n<<BigInt(64*(n-1)), total=factor<<64n
        assert.deepEqual(result.cardinality,{total:String(total),resultChanged:String(3n*factor),reasonOnly:String(1000000002n*factor),unchanged:String(total-1000000005n*factor)})
        assert.deepEqual(result.regions.map(r=>[r.oldRow,r.newRow,r.points]),[[1,1,String(factor)],[1,3,String(1000000002n*factor)],[1,4,String(2n*factor)]])
        if(n===2){
            const denied=JSON.parse(run([...args,'--禁止改值','--json'],'禁止改值'))
            assert.equal(denied.ok,false)
            assert.equal(run([...args,'--样本']),result.tests.trim())
            const same=JSON.parse(run(['变更',old,old,'边界','--禁止变化','--json']))
            assert.ok(same.ok&&same.cardinality.unchanged===String(total))
            const reason=material('仅据.qm',table(n,[['任意',0,'新']]))
            const changed=['变更',old,reason,'边界']
            assert.equal(JSON.parse(run([...changed,'--禁止改值','--json'])).cardinality.reasonOnly,String(total))
            assert.equal(JSON.parse(run([...changed,'--禁止变化','--json'],'禁止变化')).ok,false)
            for(const bad of [['--禁止变化','--禁止改值'],['--禁止变化','--限改',old],['--限改',old,'--禁止改值'],['--样本','--json'],['--报告']])run([...args,...bad],'E001')
        }
    }
    console.log('通过  最大 2^4096 输入组合计数、零点与整数边界、结果和理由分开计数、限制选项互斥')
}

function dictUpdate(){
    const small=material('小典扩容.qm',`权限（终端）
令 名列 = [“”，“甲”，“甲” + 字符（0），“甲甲”，“🙂”，“甲 ”，“甲乙”，“乙”，“1”，“一”，“壹”，“000”]
令 可变 总 = 0
遍历 容 在 范围（0，长度（名列） + 1） {
    令 可变 表：字典[整数] = 字典（）
    遍历 i 在 范围（0，容） {
        令 名 = 名列[i]
        记入（表，名，i）
        记录检查（表，名，i）
    }
    令 原表 = 表
    遍历 i 在 范围（0，容） {
        令 名 = 名列[i]
        记入（表，名，取值（表，名，-1） + 2）
        记录检查（表，名，i+2）
        断言 取或（原表[名]，-2） == i
    }
    遍历 i 在 范围（0，容） {
        令 可变 试 = 表
        令 名 = 名列[i]
        断言 取或（移除（试，名），-1） == i+2
        断言 非 已填（移除（试，名）） 且 非 已填（试[名]）
        断言 长度（试） == 容-1 且 长度（表） == 容
        遍历 j 在 范围（0，容） {
            若 i != j { 记录检查（试，名列[j]，j+2） }
        }
        试[名] = i+2
        断言 试 == 表
        总 = 总+1
    }
    遍历 名，值 在 表 { 记录检查（原表，名，值-2） }
}
输出（总）
函数 记录检查（表：字典[整数]，名：文本，目标：整数） {
    断言 已填（表[名]） 且 取值（表，名，-1） == 目标
    断言 取或（查键（表，名），-1） == 目标
}
`)
    assert.equal(run(['运行',small]),'78')
    const reuse=material('容器反复扩展.qm',`函数 构造（轮：整数） → 整数 {
    令 可变 数列：列表[整数] = []
    令 可变 库：字典[列表[整数]] = 字典（）
    遍历 i 在 范围（0，轮） {
        追加（数列，i）
        记入（库，文本（i），数列）
    }
    令 可变 总 = 0
    遍历 名，列 在 库 {
        断言 长度（列） == 整数（名）+1
        断言 列[长度（列）-1] == 整数（名）
        总 = 总 + 长度（列）
    }
    返回 总
}
令 可变 和 = 0
遍历 n 在 范围（1，3001） {
    和 = 和+构造（n % 37）
}
输出（和）
`)
    let total=0
    for(let i=1;i<=3000;i++)total+=i%37*(i%37+1)/2
    assert.equal(run(['运行',reuse]),String(total))
    const grow=material('键字增长.qm',`令 可变 表：字典[整数] = 字典（）
令 可变 键 = “”
遍历 i 在 范围（0，500） {
    键 = 键 + 字符（97+i%23）
    断言 取值（表，键，-1） == -1
    记入（表，键，i）
    断言 取值（表，键，-1） == i
}
令 旧 = 表
遍历 i 在 范围（0，500） {
    令 k = 截取（键，0，i+1）
    断言 取值（表，k，-1） == i
    若 i % 2 == 0 { 断言 取或（移除（表，k），-1） == i }
}
遍历 k，v 在 旧 {
    断言 取值（旧，k，-1） == v
    断言 已填（表[k]） == （v % 2 == 1）
}
输出（长度（表），长度（旧））
`)
    assert.equal(run(['运行',grow]),'250 500')
    const f=material('同键写回.qm',`权限（终端）
操作 改（可变 表：字典[整数]，键：文本） → 整数 {
    记入（表，键，99）
    返回 2
}
令 可变 账：字典[整数] = 字典（）
令 键 = “长的键” + 字符（0） + “金”
令 缺 = 3
令 增 = 5
记入（账，键，取值（账，键，缺） + 增）
令 之前 = 账
记入（账，键，取值（账，键，0） * 1000000000000000000）
令 存档 = 账
记入（账，键，取值（账，键，缺） - 1）
断言 取值（之前，键，0） == 8 且 取值（存档，键，0） == 8000000000000000000
断言 取值（账，键，0） == 7999999999999999999
令 另 = “乙”
记入（账，另，取值（账，键，缺） - 7999999999999999998）
记入（账，键，取值（之前，键，缺） + 增）
断言 取值（账，键，0） == 13 且 取值（账，另，0） == 1
记入（账，键，取值（账，键，0） + 改（可变 账，键））
断言 取值（账，键，0） == 15
记入（账，键，取值（账，键，改（可变 账，键）） + 1）
断言 取值（账，键，0） == 16
遍历 i 在 范围（0，10000） {
    令 名 = 文本（i % 523）
    记入（账，名，取值（账，名，1） + i）
}
令 可变 合 = 0
遍历 名，值 在 账 { 合 = 合 + 值 }
输出（合）
`)
    assert.equal(run(['运行',f]),String((9999*10000)/2+523+16+1))
    for(const [i,expr] of ['9223372036854775807） + 1','-9223372036854775808） - 1','4611686018427387904） * 2'].entries()){
        const bad=material('同键溢出'+i+'.qm',`令 可变 表：字典[整数] = 字典（）
令 键 = “甲”
记入（表，键，取值（表，键，${expr}）
`)
        run(['运行',bad],'E110')
    }
    console.log('通过  同键读写、异键与异表、跨调用快照、扩容和有符号整数溢出')
}

function integerPairs(){
    const text=[]
    const signed=n=>BigInt.asIntN(64,n)
    for(const [x,y] of [[-17n,3n],[1n,1n],[-1n,63n],[1n<<61n,1n],[-(1n<<61n)-1n,1n]]){
        text.push([x+y,x-y,x*y,x/y,x%y].map(signed).join(' '))
        text.push([x===y,x!==y,x<y,x>y,x<=y,x>=y].map(v=>v?'真':'假').join(' '))
        text.push([x&y,x|y,x^y,x<<y,x>>y].map(signed).join(' '))
    }
    text.push('0 -1 -2 真')
    assert.equal(run(['运行','工具/ir/整数边界.qm']),text.join('\n'))
    console.log('通过  16 条整数专用指令、装箱边界、负余数与符号移位')
}
function localListReads(){
    function report(src){
        const ir=JSON.parse(run(['中间码',src,'--json']))
        require('./IR验证.cjs').verify(ir)
        return ir.functions
    }
    // 操作数编号在函数内有效。按 SSA 输入取值，不能假定两个槽的写入顺序。
    function reads(fn){
        const code=fn.blocks.flatMap(b=>b.instructions)
        return code.filter(i=>i.op==='call'&&['15','80','81'].includes(i.value))
            .map(i=>[Number(i.value),...i.inputs.slice(1).map(id=>Number(code[id-1].value))])
    }
    const f=material('局部列表.qm',`权限（终端）
函数 分支（下一组：可选[列表[整数]]，位置：可选[整数]） → 整数 {
    分辨 下一组 {
        缺值 → { 返回 -1 }
        有值（表） → { 分辨 位置 {
            缺值 → { 返回 表[0] }
            有值（位） → { 返回 表[位] }
        } }
    }
}
操作 换（可变 表：列表[整数]） → 整数 {
    表[0] = 99
    返回 0
}
操作 读旧（可变 表：列表[整数]，先退：布尔） → 整数 {
    若 先退 { 返回 -1 }
    返回 表[换（可变 表）]
}
令 数 = [-7，9223372036854775807]
令 字 = [“甲”，“墨”]
令 值 = [定点（1.25），定点（-2.50）]
令 真值 = [真，假]
令 浮 = [1.25，-2.5]
令 位 = 1
输出（数[0]，数[位]，字[0]，字[位]，值[0]，值[位]，真值[0]，真值[位]，浮[0]，浮[位]）
令 选 = 函（行：列表[文本]） → 函（序：整数） → 行[序] + 字[0]
令 取 = 选（字）
输出（取（1），分支（有值（数），有值（1）），分支（有值（数），缺值（整数）），分支（缺值（列表[整数]），有值（999）））
令 可变 列 = [17]
输出（读旧（可变 列，真），列[0]，读旧（可变 列，假），列[0]）
`)
    const funcs=report(f)
    assert.deepEqual(reads(funcs[0]).slice(0,10),[0,1,2,3,4].flatMap(i=>[[80,i,0],[81,i,5]]))
    assert.deepEqual(reads(funcs.find(fn=>fn.name==='分支')),[[81,8192,8193],[80,8192,0]])
    assert.deepEqual(reads(funcs.find(fn=>fn.name==='读旧')),[[15]])
    assert.deepEqual(funcs.filter(fn=>fn.name==='匿名函数').flatMap(reads),[[15],[15]])
    assert.equal(run(['运行',f]),'-7 9223372036854775807 甲 墨 1.25 -2.5 真 假 1.25 -2.5\n墨甲 9223372036854775807 -7 -1\n-1 17 17 99')
    // 2^32 截到低位会误读第 0 项。局部下标还须按有符号 64 位解箱。
    for(const [index,expected] of [
        ['2147483648',[80,0,2147483648]],['4294967295',[80,0,4294967295]],
        ['4294967296',[15]],['-1',[15]],['-1',[81,0,1]],
        ['-9223372036854775808',[81,0,1]],['9223372036854775807',[81,0,1]]
    ]){
        const local=expected[0]===81
        const src=material('越界'+expected[0]+'-'+index+'.qm','令 表 = [11]\n'+
            (local?'令 位 = '+index+'\n':'')+'输出（表['+(local?'位':index)+']）\n')
        assert.deepEqual(reads(report(src)[0]),[expected])
        assert.match(run(['运行',src],'E110'),/下标越界/)
    }
    console.log('通过  局部列表常量与槽下标、分辨绑定、闭包、早退、写前快照及有符号越界')
}
function splitIteration(){
    // 物化值作参照。动态参数、嵌套退出、保留当前词和改写来源都不能影响游标。
    const f=material('按需分割.qm',`权限（终端）
操作 供（可变 顺序：整数，序：整数，值：文本） → 文本 {
    断言 顺序 == 序
    顺序 = 顺序 + 1
    返回 值
}
操作 核（原：文本，间：文本） {
    令 参考 = 分割（原，间）
    令 可变 顺序 = 0
    令 可变 词表：列表[文本] = []
    遍历 词 在 分割（供（可变 顺序，0，原），供（可变 顺序，1，间）） {
        追加（词表，词）
        令 已回收 = 主动回收（）
    }
    断言 顺序 == 2 且 词表 == 参考
    令 可变 文 = 原
    令 可变 隔 = 间
    令 可变 计 = 0
    遍历 号，片 在 分割（文，隔） {
        文 = 文 + “改”
        隔 = 隔 + “换”
        令 已回收 = 主动回收（）
        断言 号 == 计 且 片 == 参考[号]
        计 = 计 + 1
    }
    断言 计 == 长度（参考）
}
遍历 原 在 [“”，“甲”，“甲乙甲”，“甲甲乙乙”，“甲乙甲乙”，“甲乙甲乙丙甲乙”，“🙂🙂á👩‍💻”，字符（0）+“词”+字符（0），“这一段大于短文缓存的长度”] {
    遍历 间 在 [“”，“甲”，“甲乙”，“甲甲”，“🙂”，字符（0），“丙丙丙”] { 核（原，间） }
}
令 可变 路 = “”
遍历 首 在 分割（“甲/乙/丙/丁”，“/”） {
    遍历 号，次 在 分割（“1-2-3”，“-”） {
        若 首 == “乙” { 继续 2 }
        若 首 == “丁” { 跳出 2 }
        若 号 == 1 { 继续 }
        路 = 路 + 首 + 次
    }
}
断言 路 == “甲1甲3丙1丙3”
令 可变 长文 = “词,”
遍历 位 在 范围（0，19） { 长文 = 长文 + 长文 }
令 前 = 取值（内存统计（），“累计分配字节”，0）
令 可变 头 = “”
遍历 段 在 分割（长文，“,”） { 头 = 段；跳出 }
令 后 = 取值（内存统计（），“累计分配字节”，0）
断言 后 > 前 且 后 - 前 < 262144 且 头 == “词”
输出（路）
`)
    assert.equal(run(['运行',f]),'甲1甲3丙1丙3')
    console.log('通过  分割遍历 63 组双路径、参数顺序、快照、回收、分层跳转与长文提前退出分配上限')
}

function stableSort(){
    // 同键很多且长度不是 2 的幂。比较时分配临时对象，覆盖回收器和闭包根。
    const f=material('比较排序.qm',`权限（终端）
单位 米
单位 秒
令 大数表 = [9007199254740993米 * 1秒，9007199254740992秒 * 1米，-1米 * 1秒]
令 次序 = 排序（大数表）
令 首值：整数 = 数量（次序[0]）
断言 首值 == -1 且 数量（次序[1]） == 9007199254740992
断言 数量（次序[2]） == 9007199254740993 且 大数表[0] == 次序[2]
令 速率 = 排序（[3米 / 2秒，1米 / 4秒，-3米 / 2秒]）
令 末值：小数 = 数量（速率[2]）
断言 末值 == 1.5 且 数量（速率[0]） == -1.5 且 数量（速率[1]） == 0.25
断言 数量（0.75米） == 0.75 且 数量（0.25米 * 1秒） == 0.25
函数 先出（余数：整数，甲：整数，乙：整数） → 布尔 {
    令 键 = [甲 % 余数，乙 % 余数]
    返回 键[0] > 键[1]
}
函数 等价[T]（甲：T，乙：T） → 布尔 { 返回 假 }
令 数列 = 范围（0，32771）
令 旧表 = 数列
令 比较 = 绑定（先出，113）
令 可变 排好 = 排序（数列，比较）
断言 数列 == 旧表 且 数列[0] == 0 且 数列[32770] == 32770
输出（JSON（排好））
排好[0] = -1
断言 数列[112] == 112
断言 排序（[9，1，3，7]，等价） == [9，1，3，7]
断言 （[9，1，3，7] ▷ 排序） == [1，3，7，9]
断言 （[9，1，3，7] ▷ 排序（）） == [1，3，7，9]
断言 排序（[8]，函（左：整数，右：整数） → 左 < 右） == [8]
令 嵌套 = [[5，4]，[3，2]，[1，7]]
令 可变 次序表 = 嵌套 ▷ 排序（函（甲：列表[整数]，乙：列表[整数]） → 排序（甲）[0] < 排序（乙）[0]）
断言 次序表 == [[1，7]，[3，2]，[5，4]]
次序表[0][0] = 19
断言 嵌套[2][0] == 1
`)
    const expected=Array.from({length:32771},(_,i)=>i).sort((a,b)=>b%113-a%113)
    assert.equal(digest(run(['运行',f])),digest(JSON.stringify(expected)))
    for (const [i,cmp] of [
        '操作 错（甲：整数，乙：整数） → 布尔 { 返回 甲 < 乙 }',
        '函数 错（甲：整数） → 布尔 { 返回 假 }',
        '函数 错（甲：整数，乙：整数） → 整数 { 返回 甲 - 乙 }',
        '函数 错（甲：文本，乙：文本） → 布尔 { 返回 假 }',
        '函数 错（甲：整数，乙：整数） → 布尔 { 返回 假 }',
    ].entries()){
        const bad=material('错误比较'+i+'.qm',cmp+'\n输出（排序（[1，2]，错'+(i===4?'，错':'')+'））\n')
        run(['检查',bad],'E107')
    }
    for (const [i,value] of ['1','1.5','“米”','[2米]'].entries()) {
        const src=material('无量纲'+i+'.qm','单位 米\n输出（数量（'+value+'））\n')
        run(['检查',src],'E107')
    }
    const fail=material('比较中止.qm',`函数 严序（甲：整数，乙：整数） → 布尔 {
    断言 甲 != 乙
    返回 甲 < 乙
}
输出（排序（[2，2]，严序））
`)
    run(['运行',fail],'E110')
    console.log('通过  稳定比较排序 32771 项、嵌套快照、泛型、绑定、回调中止和类型拒绝')
}
function staticTools(){
    const demo='示例/密封清单.qm'
    for(const cmd of ['检查','权限','严查','资源检查']){
        const r=JSON.parse(run([cmd,demo,'--json']))
        assert.ok(r.ok && r.sources===1 && r.reachable===2)
        assert.equal(r.permissions,'终端、密码服务')
        assert.equal(r.testPermissions,'密码服务')
        assert.match(r.details,/装封  密码服务/)
        assert.equal(JSON.parse(run([cmd,demo,'--json','--json'],'E001')).diagnostics[0].code,'E001')
    }
    const s=JSON.parse(run(['--en','严查','docs/借书.qm','--json'],'E304')).diagnostics[0]
    assert.equal(s.code,'E304')
    assert.match(s.originalMessage,/终端/)
    assert.match(s.message,/permission/)
    const loose=material('资源/借用.qm','权限（文件）\n接 流 = 打开读流（“未打开”） 否则 错 { 终止（错） }\n关闭读流（流）\n')
    assert.equal(JSON.parse(run(['检查',loose,'--json'])).permissions,'文件')
    const r=JSON.parse(run(['资源检查',loose,'--en','--json'],'E302')).diagnostics[0]
    assert.deepEqual([r.code,r.line,r.column],['E302',2,1])
    assert.match(r.originalMessage,/使用块|使用 名/)
    assert.equal(JSON.parse(run(['资源检查','示例/分块复制.qm','--json'])).permissions,'文件、终端')
    const proof=JSON.parse(run(['体检','示例/分支证明.qm','--json']))
    assert.ok(proof.已证===1 && proof.总计===1 && proof.条款[0].已证)
    assert.match(run(['布局','示例/小书房']),/借期 3 行 4 格 枚举索引、枚举索引/)
    const raw='函数 合（甲：整数，乙：整数） → 整数 {\n返回 甲+乙\n}\n'
    const src=material('格式/原稿.qm',raw)
    run(['格式',src,'--检查'],'E100')
    const pretty=run(['格式',src])+'\n'
    assert.match(pretty,/\n    返回 /)
    const formatted=material('格式/规范稿.qm',pretty)
    assert.match(run(['格式',formatted,'--检查']),/格式一致/)
    assert.equal(fs.readFileSync(src,'utf8'),raw)
    const req=material('要求.txt','教师借期 60 天，学生 30 天。')
    const helper=run(['助写',req])
    assert.match(helper,/教师借期 60 天/)
    run(['助写',req,file('提示.md')])
    assert.equal(fs.readFileSync(file('提示.md'),'utf8').replaceAll('\r\n','\n').trim(),helper)
    console.log('通过  统一权限、严查、资源检查、证明、规则布局、格式和本地助写')
}
function main(){
    projectIcon()
    routeProof()
    staticTools()
    countDomain()
    dictUpdate()
    localListReads()
    integerPairs()
    splitIteration()
    stableSort()
    diagnostics()
    pureTasks()
    gzip()
    assert.match(run(['测试','工具/生成码表.qm']),/所有补充平面标量/)
    console.log('通过  136956 个正反向编码位置、补充平面、字节序、零字符与非法输入')
    const version=JSON.parse(run(['版本','--json']))
    const portable=version.schema==='qimo/portable/1'
    if(portable){
        const expected={win32:'windows',linux:'linux',darwin:'darwin'}[process.platform]+'-'+(process.arch==='x64'?'amd64':process.arch)
        assert.equal(version.target,expected)
    }
    console.log(version.target,version.version,version.isolation||'Windows 原生')
    assert.equal(version.version,'1.0.0')
    assert.equal(version.build,'20261228')
    const commands=JSON.parse(run(portable?['帮助','--json']:['帮助','--随行','--json']))
    assert.equal(new Set(commands.map(x=>x.name)).size,commands.length)
    const index=Object.fromEntries(commands.map(x=>[x.name,x]))
    assert.ok(index['语言服务']&&index['判表']&&index['原编']&&index['沙箱']&&!index['调试协议'])
    assert.ok(!JSON.stringify(commands).includes('--受信'))
    assert.deepEqual(JSON.parse(run(portable?['帮助','运行','--json']:['帮助','运行','--随行','--json'])),index['运行'])
    assert.ok(run(['判表','--help']).includes('qimo 判表 项目'))
    assert.deepEqual(JSON.parse(run(['判表','docs/借期.qm'])),[{名:'借期',参数:['身份','类别'],可得:['7天','30天','60天']}])
    assert.ok(run(['自检']).includes('通过'))
    assert.equal(run(['运行','docs/借书.qm']),'7册')
    assert.equal(run(['运行','示例/小书房']),'在架 7册\n教师借普通书 60天 教学备课')
    assert.match(run(['测试','示例/小书房']),/通过 4 个分区/)
    assert.match(run(['反推','示例/小书房','借期','7天']),/工具书/)
    assert.match(run(['反推','示例/小书房','借期','60天']),/教师.*普通书/)
    assert.equal(run(['运行','示例/整单出借.qm']),'库存不足 整单未借出 1册 0\n借出 2 山海经、诗经')
    assert.match(run(['测试','示例/整单出借.qm']),/失败回执仍然写回/)
    const base=['变更','示例/小书房/原案.qm','示例/小书房','借期','--限改','示例/小书房/只改教师.qmc']
    const pathReport=file('借期变更.html')
    const change=JSON.parse(run([...base,'--明细','示例/小书房/借阅.csv','--严约','示例/小书房/借期.qmc','--报告',pathReport,'--json']))
    assert.deepEqual(change.cardinality,{total:'4',resultChanged:'1',reasonOnly:'0',unchanged:'3'})
    const page=fs.readFileSync(pathReport,'utf8')
    assert.ok(page.includes('全部 4 种输入组合') && page.includes('J002') && !page.includes('J001'))
    run([...base,'--报告',pathReport],'E001')
    assert.equal(fs.readFileSync(pathReport,'utf8'),page)
    assert.ok(change.ok&&change.gate.includes('SHA-256'))
    assert.deepEqual(change.changes,[{record:2,id:'J002',region:1}])
    assert.deepEqual(change.regions.map(r=>[r.before,r.after]),[['45天','60天']])
    const wrong=material('错批.qmc','约定 借期（教师，普通书） == 59天\n')
    const failure=JSON.parse(run([...base.slice(0,5),wrong,'--json'],'不符合约定'))
    assert.equal(failure.ok,false)
    run(['测试','示例/反例.qm'],'E301')
    const unit=material('单位错.qm','单位 册\n单位 天\n输出（3册 + 1天）\n')
    run(['检查',unit],'E107')
    const host=JSON.parse(run(['目标','示例/借墨','--json']))
    assert.equal(host.main.wasiPermissionsOK,false)
    assert.equal(host.tests.appContainerPermissionsOK,true)
    assert.equal(host.tests.memoryBoxPermissionsOK,false)
    const files=JSON.parse(run(['目标','示例/销售汇总.qm','--json']))
    assert.equal(files.main.memoryBoxPermissionsOK,true)
    assert.equal(files.main.wasiPermissionsOK,false)
    assert(files.main.advice.some(line=>line.includes('--取回')))
    run(['网编','示例/借墨',file('不可用.wasm')],'E305')
    assert.ok(!fs.existsSync(file('不可用.wasm')))
    const read=material('读入.qm','输出（输入（））\n')
    assert.equal(run(['运行',read],'','契墨🙂\n'),'契墨🙂')
    const locked=fs.readFileSync('示例/并行索引/契墨.lock')
    material('锁/契墨.lock',locked)
    material('锁/主程序.qm','引入 “@计词” 为 词库\n输出（1）\n')
    material('锁/包/计词.qm','# 改动后不应被接受\n')
    run(['检查',file('锁')],'E401')
    console.log('通过  借书、整单还原、限改、反推、输入、契约、权限、锁与负例')
    const harness={file,run,material,portable}
    require('./核规/验收.cjs')(harness)
    const ruleProof=require('./核规/差分.cjs')(harness)
    if(process.argv[3])verifyCatalog(ruleProof)
}
try{main()}finally{fs.rmSync(temp,{recursive:true,force:true})}
