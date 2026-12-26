// 标准输入的分块可比请求的长度小，包含 NUL、非 UTF-8 或横跨分块的多字节字符。
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const ledger='示例/管道核账'
const stream = `权限（终端）
接 首 = 输入行（） 否则 错 { 终止（错） }
接 标 = 读定长（1） 否则 错 { 终止（错） }
分辨 读入块（0） {
    成功（误） → { 终止（“没有拒绝零上限”） }
    失败（因由） → { 断言 长度（因由） > 0 }
}
分辨 读入块（1048577） {
    成功（误） → { 终止（“没有拒绝过大上限”） }
    失败（因由） → { 断言 长度（因由） > 0 }
}
令 可变 集：列表[字节串] = []
当 真 {
    接 片 = 读入块（257） 否则 错 { 终止（错） }
    若 长度（片） == 0 { 跳出 }
    断言 长度（片） <= 257
    追加（集，片）
}
接 再读 = 读入块（1） 否则 错 { 终止（错） }
断言 长度（再读） == 0
令 总 = 拼字节串（集）
输出（首，标，长度（总），字节摘要（总））
`
function run(exe,args,body,ok=true){
    const r=spawnSync(exe,args,{input:body,timeout:115000,windowsHide:true,encoding:'utf8',maxBuffer:8<<20})
    if(r.error)throw r.error
    const log=(r.stdout+r.stderr).slice(0,450)
    assert.equal(r.signal,null,log)
    assert(ok?r.status===0:r.status>0,log)
    if(!ok)assert(!log.includes('笔，净额'),log)
    return r.stdout.replaceAll('\r\n','\n')
}
function binary(invoke){
    const prefix=Buffer.from('首行🙂\r\nX')
    const payload=Buffer.concat([Buffer.alloc(65537,255),Buffer.from('🖋中文'.repeat(2000)),Buffer.from([0,1,2,0,254])])
    const digest=createHash('sha256').update(payload).digest('hex')
    assert.equal(invoke(Buffer.concat([prefix,payload])), '首行🙂 X '+payload.length+' '+digest+'\n')
}
function invoices(invoke,full=true){
    const record=(id,cost)=>JSON.stringify({单号:id,分值:cost})
    // The first byte of 山 is the last byte of a full 64 KiB read.
    const a=record('a'.repeat(65535-Buffer.byteLength('{"单号":"'))+'山🙂',139)
    const b=record('退书',-21)
    assert.equal(invoke(Buffer.from(a+'\r\n'+b)),'2 笔，净额 118分\n')
    invoke(Buffer.from(a+'\n'+b.slice(0,-1)),false)
    invoke(Buffer.concat([Buffer.from(a+'\n{"单号":"'),Buffer.from([0xff]),Buffer.from('","分值":2}\n')]),false)
    if(full){
        const data=Buffer.from((record('江'.repeat(350),15)+'\n'+record('河'.repeat(350),-8)+'\n').repeat(8192))
        assert(data.length>16<<20)
        assert.equal(invoke(data),'16384 笔，净额 57344分\n')
    }
}
module.exports={binary,invoices,stream}
if(require.main===module){
    const tool=path.resolve(process.argv[2])
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-pipe-'))
    try{
        const src=path.join(dir,'短读.qm')
        fs.writeFileSync(src,stream)
        binary(body=>run(tool,['运行',src],body))
        invoices((body,ok)=>run(tool,['运行',ledger],body,ok))
        console.log('管道通过  预读、短读、NUL、非 UTF-8、分块、提前截断和超过 16 MiB 的 JSON Lines')
    }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})}
}
