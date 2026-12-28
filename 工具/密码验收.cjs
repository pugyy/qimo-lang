'use strict'
// 仅合成字节。每次重新生成一次性互通夹具，验收结束删除整组临时输入。
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const assert=require('node:assert/strict')
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto')
const {spawnSync}=require('node:child_process')
const tools=process.argv.slice(2).map(x=>path.resolve(x))
assert.ok(tools.length>=1 && tools.length<=2,'给出本轮构建的一个或两个开发命令')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-seal-'))
const tmp=x=>path.join(dir,x)
const demo='示例/密封清单.qm'
const blob=x=>'字节值（“'+x.toString('base64')+'”）'
const lengths=[0,1,15,16,17,61,256,4097]
const key=randomBytes(32)
function command(q,args,fail=''){
    const r=spawnSync(q,args,{windowsHide:true,timeout:150000,maxBuffer:2<<20,encoding:'utf8'})
    if(r.error)throw r.error
    const out=(r.stdout+r.stderr).replaceAll('\r\n','\n')
    assert.equal(r.signal,null)
    // 不把随机值或测试密文放入 CI 日志。
    if(fail ? r.status===0||!out.includes(fail) : r.status!==0)
        throw Error(args[0]+' '+path.basename(args[1])+' 退出码 '+r.status+' '+(out.match(/\[E\d+\]/)||[''])[0])
    return out
}
function seal(src,aad){
    const nonce=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16})
    cipher.setAAD(aad)
    return Buffer.concat([nonce,cipher.update(src),cipher.final(),cipher.getAuthTag()])
}
function check(data,src,aad){
    assert.equal(data.length,src.length+28)
    const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12),{authTagLength:16})
    decipher.setAAD(aad)
    decipher.setAuthTag(data.subarray(-16))
    assert.ok(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).equals(src))
}
function changed(data,i){
    const copy=Buffer.from(data)
    copy[i]^=1
    return copy
}
function source(name,body){
    fs.writeFileSync(tmp(name),body,{encoding:'utf8',mode:0o600,flag:'wx'})
    return tmp(name)
}
const vectors=lengths.map((n,i)=>{
    const src=randomBytes(n), aad=randomBytes([0,0,1,15,16,17,256,32][i])
    if(n>2)src[1]=0
    return {src,aad,data:seal(src,aad)}
})
const pre=`权限（密码服务，终端）
操作 字节值（值：文本） → 字节串 {
    接 取出 = Base64解码（值） 否则 错 { 终止（错） }
    返回 取出
}
操作 核对（钥：字节串，明：字节串，附：字节串，封：字节串） 需要（密码服务，终端） {
    接 解 = 开封（钥，封，附） 否则 错 { 终止（错） }
    断言 解 == 明
    接 甲 = 密封（钥，明，附） 否则 错 { 终止（错） }
    接 乙 = 密封（钥，明，附） 否则 错 { 终止（错） }
    断言 长度（甲） == 长度（明） + 28 且 甲 != 乙
    输出（“封文”，Base64编码（甲））
}
操作 拒开（钥：字节串，封：字节串，附：字节串） 需要（密码服务） {
    分辨 开封（钥，封，附） {
        成功（不应有） → { 断言 假 }
        失败（原因） → { 断言 原因 == “开封未通过认证” }
    }
}
操作 边界（） 需要（密码服务） {
    接 钥 = 安全随机（32） 否则 错 { 终止（错） }
    断言 长度（钥） == 32
    接 附 = 安全随机（1048576） 否则 错 { 终止（错） }
    令 大块 = 拼字节串（[附，附，附，附，附，附，附，附]）
    接 封 = 密封（钥，大块，附） 否则 错 { 终止（错） }
    接 明 = 开封（钥，封，附） 否则 错 { 终止（错） }
    断言 明 == 大块
    遍历 n 在 [-1，0，1048577] {
        分辨 安全随机（n） { 成功（坏） → { 断言 假 }；失败（因由） → { 断言 长度（因由） > 0 } }
    }
    令 单字 = 编码UTF8（“x”）
    分辨 密封（单字，单字，单字） { 成功（坏） → { 断言 假 }；失败（因由） → { 断言 长度（因由） > 0 } }
    分辨 密封（钥，拼字节串（[大块，单字]），单字） { 成功（坏） → { 断言 假 }；失败（因由） → { 断言 长度（因由） > 0 } }
    分辨 密封（钥，单字，拼字节串（[附，单字]）） { 成功（坏） → { 断言 假 }；失败（因由） → { 断言 长度（因由） > 0 } }
}
`
try{
    const ok='令 试钥 = '+blob(key)+'\n'
    const cases=vectors.map(v=>'核对（试钥，'+[v.src,v.aad,v.data].map(blob).join('，')+'）')
    const {data,aad}=vectors[5]
    const bad=[[changed(key,0),data,aad],[key,data,changed(aad,0)],[key,data.subarray(0,27),aad],
        ...[0,12,data.length-1].map(i=>[key,changed(data,i),aad])]
    const body=pre+ok+cases.join('\n')+'\n'+bad.map(row=>'拒开（'+row.map(blob).join('，')+'）').join('\n')+'\n边界（）\n输出（“核对完成”）\n'
    const f=source('互通.qm',body)
    const refused=source('缺权限.qm','权限（终端）\n接 生成 = 安全随机（2） 否则 错 { 终止（错） }\n输出（长度（生成））\n')
    const impure=source('误用.qm','函数 随机（） → 回执[字节串] { 返回 安全随机（32） }\n')
    const bundles=[]
    const access=source('传递权限.qm','权限（终端）\n操作 请求（） → 回执[字节串] { 返回 安全随机（32） }\n接 得到 = 请求（） 否则 错 { 终止（错） }\n输出（长度（得到））\n')
    for(const q of tools){
        const route=JSON.parse(command(q,['目标',demo,'--json']))
        assert.equal(route.main.permissions,'终端、密码服务')
        assert.equal(route.tests.permissions,'密码服务')
        assert.ok(route.main.appContainerPermissionsOK && route.main.memoryBoxPermissionsOK && !route.main.wasiPermissionsOK)
        command(q,['检查',refused],'E304')
        command(q,['检查',impure],'E304')
        command(q,['检查',access],'E304')
        if(JSON.parse(command(q,['版本','--json'])).target==='windows-x64'){
            const exe=tmp('清单.exe')
            command(q,['构建',demo,exe])
            const review=JSON.parse(command(q,['审阅',exe,'--json','--源码',demo]))
            assert.equal(review.application,route.main.permissions)
            assert.equal(review.tests,route.tests.permissions)
            assert.equal(review.rebuilt,true)
            const accepted=tmp('密封验收.exe'), signer=tmp('一次性签名')
            command(q,['密钥',signer])
            command(q,['验收',demo,accepted,'--沙箱'])
            const record=fs.readFileSync(accepted.slice(0,-4)+'.契单.md','utf8')
            assert.match(record,/入口权限\s+终端、密码服务/)
            assert.match(record,/测试权限\s+密码服务/)
            command(q,['核单',accepted,'--源码',demo])
            command(q,['签单',accepted,'--私钥',signer+'.qkey'])
            command(q,['验签',accepted,'--公钥',signer+'.qpub','--源码',demo])
            const testImage=tmp('密封测试.exe')
            command(q,['构建',demo,testImage,'--测试'])
            const tr=JSON.parse(command(q,['审阅',testImage,'--json']))
            assert.equal(tr.permissions,route.tests.permissions)
            assert.equal(tr.application,route.main.permissions)
            console.log('通过  密码服务两入口、验收契单、源码核单、签单及独立公钥验签')
            const deny=spawnSync(exe,[],{env:{...process.env,QIMO_ALLOW:'终端'},encoding:'utf8',windowsHide:true,timeout:10000})
            assert.equal(deny.stdout,'')
            assert.ok(deny.status>0 && deny.stderr.includes('E305') && deny.stderr.includes('密码服务'))
        }
        command(q,['网编',demo,tmp('拒绝.wasm')],'E305')
        assert.ok(!fs.existsSync(tmp('拒绝.wasm')))
        assert.match(command(q,['沙箱',demo]),/J002 山海经、诗经/)
        assert.match(command(q,['沙箱',demo,'--测试']),/借阅单号必须吻合/)
        const log=command(q,['沙箱',f,'--超时','100000'])
        assert.match(log,/核对完成/)
        const rows=Array.from(log.matchAll(/^封文 ([\w+/=]+)$/gm),m=>Buffer.from(m[1],'base64'))
        assert.equal(rows.length,vectors.length)
        rows.forEach((result,i)=>check(result,vectors[i].src,vectors[i].aad))
        bundles.push(rows)
    }
    if(tools.length===2)for(let i=0;i<2;i++){
        const lines=bundles[1-i].map((data,j)=>'核对（试钥，'+[vectors[j].src,vectors[j].aad,data].map(blob).join('，')+'）')
        const cross=source('交叉'+i+'.qm',pre+ok+lines.join('\n')+'\n输出（“互开通过”）\n')
        assert.match(command(tools[i],['沙箱',cross]),/互开通过/)
    }
    console.log('通过  密码服务',tools.length,'个宿主，8 组独立双向互通、6 类拒绝、权限、空消息和 8 MiB 上界')
}finally{
    key.fill(0)
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
}
