// Windows 桌面版，从教程提取实际程序。同一轮生成数据、验签、编译和交错测量。
// 只在临时目录下创建程序及输入。计时包含启动、读文件、解码、校验与退出。
'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const assert=require('node:assert/strict')
const [exe,output,n='3']=process.argv.slice(2)
const rounds=Number(n)
if(!exe || !output || !Number.isInteger(rounds) || rounds<3 || rounds>21 || rounds%2!==1 || process.platform!=='win32'){
    throw Error('在 Windows 解压目录使用 node 工具/账单基准.cjs qimo.exe 新报告.json [3 至 21 的奇数轮]')
}
const tool=path.resolve(exe)
const sha=b=>createHash('sha256').update(b).digest('hex')
const hash=f=>sha(fs.readFileSync(f))
if(fs.existsSync(output))throw Error('需要新报告路径')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-ledger-'))
const temp=(...p)=>path.join(dir,...p)
function run(bin,args,measured=false){
    const t=process.hrtime.bigint()
    const r=spawnSync(bin,args,{encoding:'utf8',windowsHide:true,timeout:240000,input:'',env:measured?{...process.env,QIMO_HEAP_MIB:'16'}:process.env})
    const ns=Number(process.hrtime.bigint()-t)
    if(r.error)throw r.error
    assert.equal(r.signal,null)
    assert.equal(r.status,0,r.stderr+r.stdout)
    return {ns,stdout:r.stdout.trim()}
}
try{
    const tutorial=fs.readFileSync('docs/逐笔核账.md','utf8').replaceAll('\r\n','\n')
    const source=tutorial.match(/```qm\n([\s\S]*?)\n```/)[1]
    const manifest=tutorial.match(/```json\n([\s\S]*?)\n```/)[1]
    const pub='packages/qimo.qpub'
    assert.equal(hash(pub),'35f310d41bc94b47099aec750a6bcc98b640b0effa19d2112426b63cd34f12e8')
    const data=temp('明细.jsonl')
    const pair=(id,cost)=>JSON.stringify({单号:id,分值:cost})+'\n'
    const chunk=Buffer.from((pair('山海经'.repeat(108),15)+pair('借墨'.repeat(162),-8)).repeat(256))
    const h=createHash('sha256')
    const fd=fs.openSync(data,'wx')
    try{
        for(let i=0;i<136;i++){
            fs.writeFileSync(fd,chunk)
            h.update(chunk)
        }
    }finally{fs.closeSync(fd)}
    assert.equal(fs.statSync(data).size,69492736)
    const cases=['1.0.0','1.0.1'].map(version=>{
        const project=temp(version),app=temp(version+'.exe')
        fs.mkdirSync(project)
        fs.writeFileSync(path.join(project,'契墨.json'),manifest)
        fs.writeFileSync(path.join(project,'主程序.qm'),source)
        run(tool,['取包',project,'packages','流式JSON@'+version,'--公钥',pub])
        run(tool,['锁定',project])
        run(tool,['核包',project])
        run(tool,['测试',project])
        run(tool,['构建',project,app])
        return {version,packageSHA256:hash(path.join(project,'包','流式JSON.qm')),appSHA256:hash(app),ns:[]}
    })
    for(let i=-1;i<rounds;i++){
        for(const x of i%2 ? [...cases].reverse() : cases) {
            const r=run(temp(x.version+'.exe'),[data],true)
            assert.equal(r.stdout,'69632 笔，净额 243712分')
            if(i>=0)x.ns.push(r.ns)
            console.log(i<0?'预热':'轮次 '+(i+1),x.version,r.stdout,(r.ns/1e6).toFixed(2)+' ms')
        }
    }
    for(const item of cases)item.medianMs=[...item.ns].sort((a,b)=>a-b)[Math.floor(rounds/2)]/1e6
    const result={schema:'qimo/ledger-benchmark/1',cpu:os.cpus()[0].model.trim(),platform:process.platform,arch:process.arch,
        heapMiB:16,rounds,warmup:1,toolSHA256:hash(tool),codeSHA256:sha(Buffer.from(source)),dataSHA256:h.digest('hex'),
        bytes:fs.statSync(data).size,records:69632,net:243712,cases,speedup:cases[0].medianMs/cases[1].medianMs}
    fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
    console.log('同轮中位数',cases.map(x=>x.medianMs.toFixed(2)+' ms').join(' → '),'耗时比',result.speedup.toFixed(2))
}finally{
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
}
