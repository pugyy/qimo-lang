'use strict'
const fs=require('node:fs')
const assert=require('node:assert/strict')
const os=require('node:os'), path=require('node:path')
const {spawnSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const {Readable}=require('node:stream')
const {daily}=require('./试点核对.cjs')
const root=path.resolve(__dirname,'..')
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-pilot-'))
const file=name=>path.join(folder,name)
const tool=path.resolve(process.argv[2]||'qimo.exe')
const loan=file('借期.wasm')
const text=data=>JSON.stringify(data)
const record=([a,b],v,r)=>text([[a,b],v,...(r===undefined?[]:[r])])
const teacher=record(['教师','普通书'],'60天','教学备课')
const ship=record(['邮寄','49.98'],'4.50元','未满 49.99 元，收取寄费')
const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex')
function cmd(exe,args,input='',code=0) {
    const p=spawnSync(exe,args,{input,encoding:'utf8',cwd:root,windowsHide:true,timeout:90000,maxBuffer:1<<20})
    if(p.error)throw p.error
    assert.equal(p.signal,null)
    assert.equal(p.status,code,JSON.stringify(args)+'\n'+p.stdout+'\n'+p.stderr)
    return p
}
function cli(args,code=0,data='') {
    const p=cmd(process.execPath,[path.join(__dirname,'试点核对.cjs'),...args],data,code)
    if(code===1) assert.equal(p.stdout,'')
    else assert.equal(p.stderr,'')
    assert.doesNotMatch(p.stdout+p.stderr,/私密示例|内部决定|普通书|教学备课/)
    return p
}
function parse(f){
    const contents=fs.readFileSync(f,'utf8')
    assert.doesNotMatch(contents,/私密示例|内部决定|普通书|教学备课/)
    return JSON.parse(contents)
}

async function check() {
    const old=file('原案.wasm'), freight=file('寄费.wasm')
    cmd(tool,['刻印','docs/借期.qm','借期',loan,'--严约','docs/借期.qmc'])
    cmd(tool,['刻印','示例/小书房/原案.qm','借期',old])
    cmd(tool,['刻印','示例/精确计费.qm','寄费',freight])
    const days=file('日报')
    fs.mkdirSync(days)
    const first=path.join(days,'上期.json'), second=path.join(days,'本期.json'), third=path.join(days,'重放.json')
    const issue=(name,date,dest)=>['核对',name,'--日期',date,'--输出',dest,'--摘要',digest(name)]
    const a=issue(loan,'2028-03-01',second)
    const equal=record(['学生','普通书'],'30天','学生借阅')
    const data=[teacher,equal,record(['教师','普通书'],'60天'),record(['教师','普通书'],'60天','内部决定'),
        record(['教师','普通书'],'45天','内部决定'),record(['私密示例','工具书'],'7天'),'[','[[]]'].join('\r\n')
    cli([...a,'--严格'],2,'\uFEFF'+data)
    const current=parse(second)
    assert.deepEqual(current.counts,{records:8,same:2,valueOnly:1,valueChanged:1,reasonOnly:1,invalid:3})
    assert.equal(current.candidate,digest(loan))
    const before=digest(second)
    cli(a,1,teacher)
    assert.equal(digest(second),before)
    cli([...issue(old,'2028-02-28',first),'--严格'],0,equal+'\n')
    cli(issue(loan,'2028-03-02',third),0,teacher+'\n')
    const report=file('核对汇总.json')
    const summary=['汇总',days,'--输出']
    cli([...summary,report,'--严格'],2)
    const merged=parse(report)
    assert.deepEqual([merged.recordedDays,merged.missingDays,merged.longestRun],[3,1,2])
    assert.deepEqual(merged.versions.map(v=>v.days),[1,2])
    assert.equal(merged.counts.records,10)
    assert.equal(merged.counts.same,4)
    const unused=file('拒绝.json')
    const reject=(args,data='')=>{
        cli(args,1,data)
        assert.ok(!fs.existsSync(unused))
    }
    reject(issue(loan,'2026-02-29',unused),teacher)
    reject(issue(loan,'2028-02-29',unused))
    reject([...issue(loan,'2028-02-29',unused).slice(0,-1),'1'.repeat(64)],teacher)
    reject([...issue(loan,'2028-02-29',unused),'--严格','--严格'],teacher)
    cli([...summary,path.join(days,'误放.json')],1)
    const nested=path.join(days,'副本')
    fs.mkdirSync(nested)
    cli([...summary,path.join(nested,'误放.json')],1)
    cli(issue(loan,'2028-02-29',file('不带后缀')),1,teacher)
    const extra=path.join(days,'额外.json')
    fs.copyFileSync(second,extra)
    reject([...summary,unused])
    fs.unlinkSync(extra)
    cli(issue(freight,'2028-02-29',extra),0,[
        ship,record(['邮寄','49.99'],'0.00元','书款满 49.99 元免邮'),record(['邮寄','49.999'],'0.00元'),
        record(['邮寄',49.99],'0.00元'),record(['邮寄','92233720368547758.08'],'0.00元'),
    ].join('\n'))
    assert.deepEqual(parse(extra).counts,{records:5,same:2,valueOnly:0,valueChanged:0,reasonOnly:0,invalid:3})
    reject([...summary,unused])
    fs.writeFileSync(extra,text({...current,date:'2028-02-29',counts:{...current.counts,records:7}}))
    reject([...summary,unused])

    for(const invalid of [{...current,date:'2028-02-29',record:'私密示例'},
        {...current,date:'2028-02-29',counts:{...current.counts,detail:'私密示例'}},
        {...current,date:'2028-02-29',counts:{...current.counts,same:3,invalid:2.5,reasonOnly:0.5}}]) {
        fs.writeFileSync(extra,text(invalid))
        reject([...summary,unused])
    }
    cli(issue(loan,'2028-02-29',unused),0,[record(['教师','普通书'],'60天','\ud800'),teacher].join('\n'))
    assert.deepEqual(parse(unused).counts,{records:2,same:1,valueOnly:0,valueChanged:0,reasonOnly:0,invalid:1})

    // 同名寄费规则仅改变输出精度时不能合并为一次试点。
    const target=file('高精度.qm'),other=file('高精度.wasm')
    const changed=fs.readFileSync(path.join(root,'示例/精确计费.qm'),'utf8')
        .replace('→ 定点[元] 精度 2','→ 定点[元] 精度 3')
    fs.writeFileSync(target,changed)
    cmd(tool,['刻印',target,'寄费',other])
    const scaleDir=file('高精度日报')
    fs.mkdirSync(scaleDir)
    cli(issue(freight,'2028-02-28',path.join(scaleDir,'28.json')),0,ship)
    cli(issue(other,'2028-02-29',path.join(scaleDir,'29.json')),0,ship)
    cli(['汇总',scaleDir,'--输出',file('精度混合.json')],1)

    // 输入按单字节切开，多字节字符、过长行和错误编码都不得串到下一行。
    const stream=Readable.from([Buffer.alloc(65537,32),Buffer.from('\n'),Buffer.from([255,10]),
        ...Array.from(Buffer.from(teacher+'\n'),b=>Buffer.from([b]))])
    assert.deepEqual((await daily(loan,'2028-02-29',undefined,stream)).counts,
        {records:3,same:1,valueOnly:0,valueChanged:0,reasonOnly:0,invalid:2})
    const lines=Buffer.from((equal+'\n').repeat(1000))
    const mass=await daily(loan,'2028-02-29',digest(loan),Readable.from(Array(100).fill(lines)))
    assert.deepEqual(mass.counts,{records:100000,same:100000,valueOnly:0,valueChanged:0,reasonOnly:0,invalid:0})
    console.log('通过  试点核对十万条、金额精度、跨版本和闰日、重复与缺失、损坏输入和拒绝覆盖')
}
check().finally(()=>fs.rmSync(folder,{recursive:true,force:true,maxRetries:4}))
