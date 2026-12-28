// 五种工具均交叉构建全部三个终端架构，比较生成字节。
// Linux 和 macOS 另直接装载本机产物，不使用外部模拟器或 WASI 中转。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const digest = b=>require('node:crypto').createHash('sha256').update(b).digest('hex')
const [, , exe, catalogPath, reportPath] = process.argv
if (!reportPath || process.argv.length!==5) throw Error('用法 node 工具/原编验收.cjs 工具 catalog.json terminal.json')
const tool=path.resolve(exe)
const streams=require('./管道验收.cjs')
const catalog=JSON.parse(fs.readFileSync(catalogPath))
assert.equal(catalog.schema,'qimo/platform/2')
const here=process.platform+'-'+process.arch
const local=({'linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-arm64':'macos-arm64'})[here]
assert.ok(local || here==='win32-x64','不支持的原编验收平台 '+here)
const targets=['linux-x64','linux-arm64','macos-arm64']
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-native-'))
const file=name=>path.join(tmp,name)
let counter=0, ran=0
function call(bin,args,input='',fail=false) {
    const r=spawnSync(bin,args,{input,encoding:'utf8',maxBuffer:32<<20,windowsHide:true,timeout:95000})
    if(r.error)throw r.error
    const what=[bin,...args].join(' ')+'\n'+(r.stdout+r.stderr).slice(0,1300)
    assert.equal(r.signal,null,what)
    assert.ok(fail?r.status>0:r.status===0,what+' 退出 '+r.status)
    return r
}
function fixture(name,src) {
    const f=file(name+'.qm')
    fs.writeFileSync(f,src,{flag:'wx'})
    return f
}
function verifyPages(b) {
    // 独立核对 LC_CODE_SIGNATURE、CodeDirectory、每个 4 KiB 页的 SHA-256 及签名边界。
    const le=i=>b.readUInt32LE(i), be=i=>b.readUInt32BE(i)
    assert.equal(le(0),0xfeedfacf)
    assert.equal(le(4),0x0100000c)
    assert.equal(le(12),2)
    assert.ok(le(24)&0x200000)
    const segments=[]
    let p=32,hit=0,execLimit=0,bind=0,bindSize=0
    for(let i=0;i<le(16);i++){
        const n=le(p+4)
        assert.ok(n>=8&&n%8===0&&p+n<=b.length)
        if(le(p)===25){
            const tag=i=>b.toString('ascii',i,i+16).split('\0')[0]
            const name=tag(p+8), off=Number(b.readBigUInt64LE(p+40)), size=Number(b.readBigUInt64LE(p+48))
            assert.equal(le(p+56),le(p+60))
            const sections=Array.from({length:le(p+64)},(_,i)=>{
                const section=p+72+i*80
                assert.equal(tag(section+16),name)
                return tag(section)
            })
            segments.push([name,le(p+60),sections])
            assert.equal(off%16384,0)
            if(name==='__TEXT') {
                assert.equal(off,0)
                execLimit=size
            } else if(name==='__RODATA'){
                assert.equal(off,execLimit)
                assert.equal(off,16384+le(16384+4))
                assert.equal(off+size,16384+le(16384+8))
            }
        }
        if(le(p)===0x80000022){
            bind=le(p+16)
            bindSize=le(p+20)
        }
        if(le(p)===29){
            hit++
            const pos=le(p+8), len=le(p+12)
            assert.equal(pos+len,b.length)
            assert.equal(be(pos),0xfade0cc0)
            assert.equal(be(pos+4),len)
            assert.equal(be(pos+8),1)
            const c=pos+be(pos+16),base=c+be(c+16),count=be(c+28)
            assert.equal(be(c),0xfade0c02)
            assert.equal(be(c+12),0x20002)
            assert.equal(be(c+32),pos)
            assert.equal(be(c+36),0x2002000c)
            assert.ok(execLimit>16384)
            assert.equal(b.readBigUInt64BE(c+72),BigInt(execLimit))
            assert.equal(count,Math.ceil(pos/4096))
            assert.equal(base+32*count,b.length)
            for(let j=0;j<count;j++){
                assert.equal(b.subarray(base+32*j,base+32*j+32).toString('hex'),digest(b.subarray(4096*j,Math.min(pos,4096*(j+1)))))
            }
        }
        p+=n
    }
    assert.equal(p,32+le(20))
    assert.equal(hit,1)
    assert.deepEqual(segments,[['__PAGEZERO',0,[]],['__TEXT',5,['__text']],['__RODATA',1,['__const']],
        ['__DATA',3,['__data','__bss']],['__LINKEDIT',1,[]]])
    // 只绑定在 __DATA，不允许 dyld 写只读页。
    assert.ok(bind>execLimit && bind+bindSize<=b.length)
    assert.equal(b[bind],0x51) // BIND_OPCODE_SET_TYPE_IMM | BIND_TYPE_POINTER
    let cursor=bind+1
    for(const [i,func] of ['_read','_write','_exit','_memmove','_memset','___error','_arc4random_buf'].entries()) {
        assert.deepEqual([...b.subarray(cursor,cursor+4)],[0x73,64+8*i,0x11,0x40])
        cursor+=4
        assert.equal(b.toString('ascii',cursor,cursor+func.length),func)
        cursor+=func.length
        assert.equal(b[cursor++],0)
        assert.equal(b[cursor++],0x90)
    }
    assert.ok(cursor<bind+bindSize && b.subarray(cursor,bind+bindSize).every(n=>n===0))
}
function verifyELF(b,target){
    assert.equal(b.subarray(0,7).toString('hex'),'7f454c46020101')
    assert.equal(b.readUInt16LE(16),3)
    const arm=target==='linux-arm64', page=arm?65536:4096
    assert.equal(b.readUInt16LE(18),arm?183:62)
    const word=i=>Number(b.readBigUInt64LE(i))
    const ph=word(32)
    assert.equal(ph,64)
    assert.equal(word(24),page)
    assert.equal(b.readUInt16LE(54),56)
    assert.equal(b.readUInt16LE(56),4)
    assert.equal(b.length%page,0)
    const segments=Array.from({length:4},(_,i)=>{
        const h=ph+i*56
        assert.equal(word(h+8),word(h+16))
        assert.equal(word(h+8),word(h+24))
        assert.equal(word(h+8)%page,0)
        return [b.readUInt32LE(h),b.readUInt32LE(h+4),word(h+8),word(h+32),word(h+40),word(h+48)]
    })
    const ro=page+b.readUInt32LE(page+4)
    const context=page+b.readUInt32LE(page+8)
    assert.ok(ro>page && ro<context)
    assert.equal(context,b.length)
    // 代码页不可写，函数表、数据和许可不可执行。上下文与线性内存从零填充区开始。
    assert.deepEqual(segments,[
        [1,5,0,ro,ro,page],
        [1,4,ro,context-ro,context-ro,page],
        [1,6,context,0,b.readUInt32LE(page+36)*65536+16384,page],
        [0x6474e551,6,0,0,0,16],
    ])
    const data=page+b.readUInt32LE(page+20)
    assert.equal(data,ro+b.readUInt32LE(page+12)*8)
    assert.ok(data+b.readUInt32LE(page+24)<=context)
    assert.ok(page+b.readUInt32LE(page+16)<ro)
}
function build(src,test,target,excluded=false) {
    const dest=file('程序'+counter++)
    const args=['原编',src,dest,'--目标',target,...(test?['--测试']:[])]
    const r=call(tool,args,'',excluded)
    if(excluded){
        assert.match(r.stderr+r.stdout,/E305/)
        assert.ok(!fs.existsSync(dest))
        return null
    }
    const b=fs.readFileSync(dest)
    if(target.startsWith('linux-'))verifyELF(b,target)
    else verifyPages(b)
    if(local===target){
        assert.ok(fs.statSync(dest).mode&0o100)
        if(target==='macos-arm64')call('/usr/bin/codesign',['--verify','--strict',dest])
    }
    return {dest,sha256:digest(b)}
}
function cases(target) {
    const src=fixture('终端交互'+target,`权限（终端）
令 各 = 参数（）
接 全 = 标准输入（） 否则 错 { 终止（错） }
接 已写 = 写诊断（“诊断 ” + 各[1]） 否则 错 { 终止（错） }
输出（长度（各），各[0]，各[1]，长度（各[2]），各[3]）
输出（字节长度（全），字节摘要（编码UTF8（全）））
`)
    const one=build(src,false,target), two=build(src,false,target)
    assert.equal(one.sha256,two.sha256)
    const refused=call(tool,['原编',src,one.dest,'--目标',target],'',true)
    assert.match(refused.stderr+refused.stdout,/E002/)
    assert.equal(digest(fs.readFileSync(one.dest)),one.sha256)
    if(local===target){
        const body='契墨\t🐋\n'.repeat(25000)
        const pipe=call(one.dest,['借 书','💡','','--测试'],body)
        assert.equal(pipe.stdout,'4 借 书 💡 0 --测试\n'+Buffer.byteLength(body)+' '+digest(body)+'\n')
        assert.equal(pipe.stderr,'诊断 💡')
        const bytes=build(fixture('原始字节',streams.stream),false,target)
        streams.binary(body=>call(bytes.dest,[],body).stdout)
        const ledger=build('示例/管道核账',false,target)
        streams.invoices((body,ok)=>call(ledger.dest,[],body,ok===false).stdout)
        const def=file('按本机目标')
        call(tool,['构建',src,def])
        assert.equal(digest(fs.readFileSync(def)),one.sha256)
    }
    console.log('通过 ',target,'映像布局、可复现性和拒绝覆盖',local===target?'及系统装载、参数与标准流':'')
    return one.sha256
}
const rows=[],samples={}
try {
    for(const target of targets)samples[target]=cases(target)
    for(const entry of catalog.rows) {
        const {source,entry:name}=entry
        const test=name==='tests'
        const row={source,entry:name}
        for(const target of targets){
            const app=build(source,test,target,!entry.wasmSHA256)
            row[target]=app?app.sha256:'E305'
            if(!app||target!==local)continue
            const r=call(app.dest,[],'',!!entry.failure)
            if(entry.failure){
                assert.equal(entry.failure,'E301')
                assert.match(r.stderr+r.stdout,/E301/)
            }else{
                let out=r.stdout.replaceAll('\r\n','\n')
                if(!test && source==='示例/回收压力.qm'){
                    assert.match(out,/^1088890\n\d+ \d+ \d+\n$/)
                    out='1088890\n'
                }
                // “测试完成”由命令行在测试成功时补写，独立程序只输出测试本身的文本。
                if(test)out+='测试完成\n'
                assert.equal(digest(out),entry.stdoutSHA256,source+' '+name+' 标准输出\n'+out.slice(0,300))
                assert.equal(digest(r.stderr.replaceAll('\r\n','\n')),entry.stderrSHA256,source+' '+name+' 诊断流')
            }
            ran++
        }
        rows.push(row)
    }
    assert.equal(ran,local?catalog.built:0)
    fs.writeFileSync(reportPath,JSON.stringify({schema:'qimo/native/1',here,targets,ran,samples,rows},null,2)+'\n',{flag:'wx'})
    console.log('通过 ',here,targets.join(' / '),'每个目标',catalog.built,'个原生映像，',catalog.excluded,'个平台拒绝，本机直接执行',ran)
}finally{
    fs.rmSync(tmp,{recursive:true,force:true})
}
