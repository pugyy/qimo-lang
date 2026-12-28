// 验收优化与未优化的行为、整域变化、回执和离线课程。只用 Node 内置模块。
'use strict'
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads')

if(!isMainThread){
    if(workerData?.noCrypto)Object.defineProperty(globalThis,'crypto',{value:{}})
    globalThis.self=globalThis
    globalThis.postMessage=(result,list)=>parentPort.postMessage(result,list)
    require(path.join(__dirname,'../研习台/运行.js'))
    parentPort.on('message',data=>{
        if(data===null){parentPort.close();return}
        return self.onmessage({data})
    })
    return
}
const q=path.resolve(process.argv[2]||'qimo.exe')
const cc=path.join(path.dirname(q),'qmcc.exe')
const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-language-'))
const tmp=name=>path.join(cwd,name)
function source(name,body){
    fs.writeFileSync(tmp(name),body)
    return tmp(name)
}
function invoke(exe,args,fail=''){
    const r=spawnSync(exe,args,{timeout:45000,windowsHide:true,cwd,encoding:'utf8',maxBuffer:8<<20})
    if(r.error)throw r.error
    const log=(r.stdout+r.stderr).replaceAll('\r\n','\n').trim()
    assert.equal(r.signal,null,log.slice(0,500))
    assert.ok(fail?r.status>0&&log.includes(fail):r.status===0,JSON.stringify(args)+'\n'+log.slice(0,760))
    return log
}
const run=(...a)=>invoke(q,a), reject=(reason,...a)=>invoke(q,a,reason)
function recursion(){
    const program=source('自递.qm',`函数 合计（数：整数） → 整数 {
    若 数 <= 0 { 返回 0 }
    返回 数 + 合计（数 - 1）
}
函数 双支（数：整数） → 整数 {
    若 数 < 2 { 返回 数 }
    返回 双支（数 - 1） + 双支（数 - 2）
}
函数 阶乘（数：整数） → 整数 {
    若 数 < 2 { 返回 1 }
    返回 数 × 阶乘（数 - 1）
}
函数 右侧（数：整数） → 整数 {
    若 数 <= 1 { 返回 10000 }
    返回 整除（右侧（数 - 1），数 - 5）
}
函数 双层（数：整数） → 整数 {
    若 数 <= 3 { 返回 1 }
    返回 双层（双层（数 - 2）） + 1
}
函数 有保证（数：整数） → 整数
    保证 结果 < 3
{
    若 数 < 2 { 返回 1 }
    返回 有保证（数 - 1） + 1
}
若 长度（参数（）） == 99 { 输出（“只读验收甲乙”， “只读验收甲乙”） }
令 项 = 参数（）
令 n = 整数（项[1]）
若 项[0] == “sum” { 输出（合计（n）） }
否则 若 项[0] == “mul” { 输出（阶乘（n）） }
否则 若 项[0] == “div” { 输出（右侧（n）） }
否则 若 项[0] == “ensure” { 输出（有保证（n）） }
否则 { 输出（双支（n），双层（n）） }
`)
    const opt=tmp('优化.exe'), base=tmp('常规.exe')
    invoke(cc,[program,opt])
    invoke(cc,['基线',program,base])
    const review=JSON.parse(run('审阅',opt,'--json','--源码',program))
    assert.equal(review.rebuilt,true)
    const verify=invoke('python',['-X','utf8',path.join(__dirname,'展开验收.py'),opt,'只读验收甲乙'])
    console.log(verify)
    for(const [kind,n,check,error] of [
        ['sum',998,'498501'],['sum',999,'','调用过深'],['sum',-27,'0'],
        ['mul',20,'2432902008176640000'],['mul',21,'','E110'],
        ['div',4,'-1666'],['div',10,'','E110'],['ensure',8,'','E301'],
        ['fib',0,'0 1'],['fib',2,'1 1'],['fib',15,'610 2'],['fib',22,'17711 2']
    ]){
        const args=[kind,String(n)]
        const a=invoke(opt,args,error), b=invoke(base,args,error)
        assert.equal(a,b,'递归结果或错误位置与未优化实现不同 '+kind+' '+n)
        if(!error)assert.equal(a,check)
    }
    console.log('通过  递归、具名栈、溢出、除零、契约和调用深度与常规生成一致')
}
function rules(){
    const table=rows=>'规则 定额（甲：整数，乙：整数） → 整数 {\n'+rows.map(([a,b,v,r])=>'    当 '+a+'，'+b+' 则 '+v+' 因 “'+r+'”\n').join('')+'}\n'
    const original=source('原稿.qm',table([['任意','任意',1,'原']]))
    const snap=tmp('原稿.json')
    run('接口快照',original,snap)
    const current=tmp('新稿.qm'), approval=tmp('授权.qmc')
    const check=(rows,text,err='')=>{
        source('新稿.qm',table(rows))
        source('授权.qmc',text)
        const cmd=['变更',original,current,'定额','--限改',approval,'--json']
        const result=JSON.parse(invoke(q,cmd,err))
        assert.equal(result.ok,!err)
        if(result.gate)assert.ok(result.gate.includes('SHA-256'))
    }
    const reason=[['任意','任意',1,'更新']]
    check(reason,'约定 定额（任意，任意） == 1 因 “更新”\n')
    check(reason,'约定 定额（任意，任意） == 1\n','不符合约定')
    reject('E403','兼容',current,snap,'--行为',original)
    const half=[['未满 0','任意',1,'原'],['满 0','任意',2,'原']]
    check(half,'约定 定额（满 0，未满 0） == 2\n约定 定额（满 0，满 0） == 2\n')
    check(half,'约定 定额（满 0，满 0） == 2\n','越界改动')
    check(half,'约定 定额（任意，任意） == 2\n','仍有未改输入')
    check(half,'约定 定额（满 0，任意） == 2\n约定 定额（满 1，满 0） == 2\n','E206')
    check(half,'约定 定额（满 0，任意） == 2\n')
    const edge=[['未满 9223372036854775807','任意',1,'原'],['满 9223372036854775807','任意',2,'原']]
    check(edge,'约定 定额（9223372036854775807，任意） == 2\n')
    const low=[['未满 -9223372036854775807','任意',3,'原'],['满 -9223372036854775807','任意',1,'原']]
    check(low,'约定 定额（未满 -9223372036854775807，任意） == 3\n')
    source('新稿.qm',table(half.map(([a,b])=>[a,b,1,'原'])))
    assert.match(run('兼容',current,snap,'--行为',original),/判表行为兼容/)
    console.log('通过  横纵分割、极端端点、依据变更、未改足、越界与行为基线')
}
function bothTargets(file,check){
    const exe=tmp('程序.exe'), wasm=tmp('程序.wasm')
    run('构建',file,exe)
    run('网编',file,wasm)
    const runner="const {WASI}=require('node:wasi'); const w=new WASI({version:'preview1',args:process.argv.slice(1)});"+
        "const m=new WebAssembly.Module(require('node:fs').readFileSync(process.argv[1]));"+
        "process.exitCode=w.start(new WebAssembly.Instance(m,{wasi_snapshot_preview1:w.wasiImport}))"
    try{
        return check((args,fail)=>invoke(exe,args,fail),
            (args,fail)=>invoke(process.execPath,['--no-warnings','-e',runner,wasm,...args],fail))
    }finally{fs.unlinkSync(exe);fs.unlinkSync(wasm)}
}
function listSnapshots(){
    // 一次编译涵盖空列、最小容量、内嵌槽和外部分配的边界。越界项用参数独立执行。
    const widths=[0,1,4,5,8,9,16,257]
    const literals=widths.map(n=>`令 可变 列${n}：列表[整数] = [${Array.from({length:n},(_,i)=>i).join('，')}]
验列（可变 列${n}，${n}）`).join('\n')
    const file=source('验证.qm',`操作 验列（可变 列：列表[整数]，宽：整数） {
    令 前 = 列
    追加（列，9223372036854775807）
    令 后 = 列
    列[宽] = -9223372036854775808
    断言 长度（前） == 宽 且 长度（列） == 宽 + 1
    断言 后[宽] == 9223372036854775807 且 列[宽] == -9223372036854775808
    遍历 i 在 范围（0，宽） { 断言 列[i] == i 且 前[i] == i }
}
${literals}
令 可变 子 = [-9223372036854775808，9223372036854775807]
令 项 = 参数（）
若 长度（项） > 0 {
    令 位 = 整数（项[1]）
    若 项[0] == “读” { 输出（子[位]） } 否则 { 子[位] = 1 }
}
令 可变 树 = [子，子]
令 旧 = 树
子[0] = 77
树[0][0] = 88
树[1] = 子
追加（树，子）
子[0] = 99
树[2][1] = 0
遍历 i 在 范围（0，4096） { 追加（树，[i，-i]） }
断言 树[2][0] == 77 且 树[1][1] == 9223372036854775807 且 子[1] == 9223372036854775807
输出（长度（树），树[4098][1]，树[0][0]，树[1][0]，树[2][1]，子[0]，旧[0][0]，旧[1][1]）
`)
    bothTargets(file,(...targets)=>{
        for(const execute of targets){
            assert.equal(execute([]),'4099 -4095 88 77 0 99 -9223372036854775808 9223372036854775807')
            for(const op of ['读','写'])for(const index of ['-9223372036854775808','9223372036854775807'])
                assert.match(execute([op,index],'E110'),/下标越界/)
        }
    })
    console.log('通过  原生与 WASI 列表容量边界、嵌套写前快照、扩容及装箱下标越界')
}
function orders(){
    const count=100000, file=path.join(__dirname,'一致性/批单.qm')
    const [native,web]=bothTargets(file,(...targets)=>targets.map(execute=>execute([String(count)]).split('\n')))
    assert.equal(native.length,count);assert.equal(web.length,count)
    let seed=20261227, failed=0, direct=0
    for(let i=0;i<count;i++){
        // 乘积不超过 104 万亿，处于 JS 的整数精确表示范围。
        seed=(seed*48271)%2147483647
        const start=seed%127, add=Math.floor(seed/127)%47, take=Math.floor(seed/5969)%181
        const left=start+add-take
        const value=left<0?-1:seed%5===0?-2:left
        if(value<0)++failed
        if(value===-2)++direct
        const expected=[i,value,...(value<0?[12,start,i,1]:[123,left,take,2]),failed].join(' ')
        assert.equal(native[i],expected,'x64 批单 '+i)
        assert.equal(web[i],expected,'WASI 批单 '+i)
    }
    const body=fs.readFileSync(file,'utf8')
    const invalid=(why,s)=>reject(why,'检查',source('验证.qm',s))
    invalid('E115','操作 写（可变 甲：整数） → 整数\n    失败还原\n{ 返回 1 }\n')
    invalid('E115',body.replace('    失败还原','    失败还原\n    失败还原'))
    invalid('E115','操作 写（可变 甲：整数，可变 乙：整数） { 甲 = 1 }\n令 可变 值 = 0\n写（可变 值，可变 值）\n')
    invalid('E301',body.replace('原值（计）','原值（原值（计））'))
    console.log('通过  具名实参、快照、失败写回和还原',count,'单，成功',count-failed,'主动失败',direct,'传递失败',failed-direct)
}
// 正常完成时主动关闭通信口，等压缩流、摘要和 Wasm 编译收尾。只在超时/失败时强制结束。
async function closeRunner(worker){
    if(worker.threadId===-1)throw Error('研习台工作线程提前退出')
    await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('研习台工作线程退出超时')),5000)
        worker.once('exit',code=>{
            clearTimeout(timer)
            if(code!==0)reject(Error('研习台工作线程退出码 '+code))
            else resolve()
        })
        worker.once('error',reject)
        worker.postMessage(null)
    })
}
async function browser(){
    console.log('研习台  核对嵌入资源与缺少摘要能力时的诊断')
    const lab=fs.readFileSync(process.argv[3]||path.join(__dirname,'../契墨研习台.html'),'utf8')
    // 工作线程单测读取磁盘源码，先核对最终交付的 HTML，避免错测另一版脚本。
    const normalized=lab.replaceAll('\r\n','\n')
    for(const name of ['运行.js','交互.js','样式.css']){
        const src=fs.readFileSync(path.join(__dirname,'../研习台',name),'utf8').replaceAll('\r\n','\n')
        assert.ok(src.length>0&&normalized.includes(src),'研习台未嵌入当前的 '+name)
    }
    const examples=JSON.parse(/id="examples">([^]*?)<\/script>/.exec(lab)[1])
    const [,hash,data]=/id="compiler" data-hash="([a-f0-9]{64})">([^]*?)<\/script>/.exec(lab)
    let worker=new Worker(__filename,{workerData:{noCrypto:true}})
    function request(data){
        return new Promise((resolve,reject)=>{
            const label=data.mode||'校验编译器'
            const timer=setTimeout(()=>fail(Error('研习台执行超时 '+label)),15000)
            function exited(code){fail(Error('研习台在 '+label+' 时提前退出，退出码 '+code))}
            function clear(){clearTimeout(timer);worker.off('message',received);worker.off('error',fail);worker.off('exit',exited)}
            function fail(e){clear();reject(e)}
            function received(r){clear();resolve(r)}
            worker.once('message',received);worker.once('error',fail);worker.once('exit',exited)
            worker.postMessage(data)
        })
    }
    try{
        const unsupported=await request({init:true,data:data.trim(),hash})
        assert.equal(unsupported.initError,true)
        assert.match(unsupported.err,/SHA-256/)
        await closeRunner(worker)
        console.log('研习台  校验错误摘要、正确摘要与编译器加载')
        worker=new Worker(__filename)
        const changed=await request({init:true,data:data.trim(),hash:'0'.repeat(64)})
        assert.equal(changed.initError,true)
        assert.match(changed.err,/校验失败/)
        const init=await request({init:true,data:data.trim(),hash})
        assert.ok(init.ready,init.err)
        assert.ok(examples.length>=16)
        assert.equal(new Set(examples.map(x=>x.id)).size,examples.length)
        console.log('研习台  运行课程与变更单',examples.length)
        for(const x of examples){
            const r=await request({mode:'运行',source:x.code,file:x.file,input:x.input||''})
            assert.equal(r.code,0,x.id+' '+r.err)
            if(x.id==='borrow')assert.equal(r.out.trim(),'7册')
            if(x.id==='rollback'){
                assert.equal(r.out.trim(),'库存不足 整单未借出 1册 0\n借出 2 山海经、诗经')
                const t=await request({mode:'测试',source:x.code})
                assert.equal(t.code,0,t.err)
                assert.match(t.out,/失败回执仍然写回/)
            }
            if(x.id==='approval'){
                const diff=code=>request({mode:'变更单',params:[x.table],source:JSON.stringify({旧:x.base,新:code,限改:x.approval,明细:x.csv,约:''})})
                assert.equal(r.out.trim(),'60天')
                const ok=await diff(x.code)
                assert.equal(ok.code,0,ok.err)
                assert.equal(JSON.parse(ok.out).data.ok,true)
                assert.deepEqual(JSON.parse(ok.out).data.cardinality,{total:'4',resultChanged:'1',reasonOnly:'0',unchanged:'3'})
                assert.deepEqual(JSON.parse(ok.out).data.changes,[{record:2,id:'J002',region:1}])
                const bad=await diff(x.code.replace('30天','31天'))
                assert.equal(bad.code,0,bad.err)
                assert.equal(JSON.parse(bad.out).data.ok,false)
                assert.match(JSON.parse(bad.out).summary,/越界改动/)
            }
        }
        console.log('研习台  对照模块、体检、文件名与输入限额')
        const body=examples.find(x=>x.id==='borrow').code
        const badUnit=body.replace('单位 册\n\n','单位 册\n单位 元\n').replace('10册，3册','10册，3元')
        const file='05-Contract (借书).qm'
        const ready=await request({mode:'下载模块',source:body,file})
        assert.equal(ready.code,0,ready.err)
        run('网编',source(file,body),tmp('借书.wasm'))
        assert.ok(fs.readFileSync(tmp('借书.wasm')).equals(ready.binary),'同名草稿离线导出须与桌面网编逐字节相同')
        const proof=source=>request({mode:'体检',params:['--json'],source,file})
        const proven=JSON.parse((await proof(body)).out)
        assert.equal(proven.已证,1)
        assert.ok(proven.条款[0].位置.endsWith(file+':5:5'))
        const kept=JSON.parse((await proof(body.replace('库存 - 借阅','库存 + 借阅'))).out)
        assert.equal(kept.已证,0)
        assert.equal(kept.条款[0].已证,false)
        const errors=JSON.parse((await proof(badUnit)).out)
        assert.equal(errors.schema,'qimo/check/1')
        assert.equal(errors.diagnostics[0].code,'E107')
        for(const [mode,code,site] of [
            ['检查',badUnit,':10:4'],
            ['运行',body.replace('10册，3册','10册，11册'),':4:5'],
            ['运行',body.replace('库存 - 借阅','库存 + 借阅'),':5:5']
        ]){
            const r=await request({mode,source:code,file})
            assert.notEqual(r.code,0)
            assert.ok(r.err.includes(file+site)&&!r.err.includes(':工程/'),r.err)
        }
        for(const file of ['../逃逸.qm','a\\b.qm','备份.qm\n不合法.qm','x:y.qm','@包.qm']){
            const r=await request({mode:'检查',source:badUnit,file})
            assert.match(r.err,/草稿\.qm:10:4/)
        }
        const large=await request({mode:'检查',source:' '.repeat(262145),file})
        assert.notEqual(large.code,0)
        assert.match(large.err,/256 KiB/)
        await closeRunner(worker)
        console.log('通过  离线研习台实际编译器与运行器、练习',examples.length,'及借阅限改、同名导出、诊断和草稿限额')
    }finally{if(worker.threadId!==-1)await worker.terminate()}
}
async function main(){
    try{recursion();rules();orders();listSnapshots();await browser()}
    finally{fs.rmSync(cwd,{recursive:true,force:true,maxRetries:4})}
}
main().catch(e=>{console.error(String(e?.stack||e).slice(0,2000));process.exitCode=1})
