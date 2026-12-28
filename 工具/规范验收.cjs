'use strict'
// 从说明页提取源码，用固定的命令参数核对示例。文档内的 shell 片段仅供人阅读。
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const {run}=require('./参照/index.cjs')
const root=path.resolve(__dirname,'..')
const tool=path.resolve(process.argv[2] || 'qimo.exe')
const normalized=s=>s.replaceAll('\r\n','\n')
const sample=f=>normalized(fs.readFileSync(path.join(root,f),'utf8'))
function blocks(f,language) {
    return [...sample(f).matchAll(/^~~~([a-z]+)\n(.*?)^~~~[ \t]*$/gms)]
        .filter(m=>m[1]===language).map(m=>m[2])
}
function invoke(verb,file,flags=[],error=null) {
    const p=spawnSync(tool,[verb,file,...flags],{cwd:root,windowsHide:true,encoding:'utf8',timeout:90000,maxBuffer:2<<20})
    if(p.error) throw p.error
    assert.equal(p.signal,null)
    const out=normalized(p.stdout),err=normalized(p.stderr)
    const msg=verb+' '+path.basename(file)+'\n'+(err+out).slice(0,600)
    if(error) {
        assert.ok(p.status>0,msg)
        assert.ok((err+out).includes('['+error.code+']'),msg)
        assert.ok((err+out).includes(path.basename(file)+':'+error.line+':'),msg)
        return err+out
    }
    assert.equal(p.status,0,msg)
    assert.equal(err,'',msg)
    return out
}
function result(text,mode,expected) {
    const file=path.join(tmp,'规范示例.qm')
    fs.writeFileSync(file,text)
    const out=invoke(mode==='test'?'测试':'运行',file)
    assert.equal(out,expected)
    const ref=run(text,{mode})
    assert.equal(ref.ok,true,JSON.stringify(ref.diagnostic))
    assert.equal(ref.stdout,out)
}
function rejected(text,from,to,code,line) {
    const file=path.join(tmp,'规范拒绝.qm')
    const changed=text.replace(from,to)
    assert.notEqual(changed,text)
    const ref=run(changed)
    assert.equal(ref.ok,false)
    assert.equal(ref.diagnostic.code,code)
    assert.equal(ref.diagnostic.line,line)
    fs.writeFileSync(file,changed)
    invoke('运行',file,[],{code,line})
}

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-doc-'))
try {
    const zh=blocks('README.md','text')
    const en=blocks('README.en.md','qm')
    const guide=blocks('docs/guide.en.md','qm')
    assert.equal(zh[0],en[0])
    assert.equal(zh[0],guide[0])
    assert.ok(zh[1].endsWith(guide[1]))
    assert.equal(zh[1].trimEnd(),sample('示例/小书房/借期.qm').trimEnd())
    assert.equal(invoke('运行','示例/小书房'),zh[2])
    result(zh[0],'main','7册\n')

    const file='docs/spec.en.md', src=blocks(file,'qm')
    const outputs=['7册\n','0.33 0.125\n','B A C A\n','21 13\n','不足 3\n成功 1\n','7 7 9\n']
    assert.equal(src.length,outputs.length,'请同时更新规范示例和验收')
    for(const [i,text] of src.entries()) result(text,'main',outputs[i])
    result(src[0],'test','通过  全部借出\n测试完成\n')
    rejected(src[0],'3册','3','E107',11)
    rejected(src[0],'3册','11册','E301',5)
    rejected(src[0],' - ',' + ','E301',6)
    rejected(src[3],'轨：可变 序','轨：序','E115',14)
    rejected(src[4],'失败还原','','E301',6)

    // 不允许把任务和任务组的运行库编号当成可打印的语言值。
    const task='函数 取（x：整数） → 整数 { 返回 x }\n任务组 组 { 发起 甲 = 取（1）；输出（等待（甲）） }\n'
    result(task,'main','1\n')
    for(const expr of ['甲','文本（甲）','组','文本（组）']) rejected(task,'等待（甲）',expr,'E302',2)

    let comparisons=0,tests=0
    for (const name of ['分账核对','分辨','单位检查','装箱','量纲']) {
        const file='示例/'+name+'.qm'
        const text=sample(file)
        for(const mode of ['main','test']) {
            const ref=run(text,{mode,file})
            assert.equal(ref.ok,true,file+' '+mode+' '+JSON.stringify(ref.diagnostic))
            if(mode==='test' && ref.tests.length===0) continue
            const output=invoke(mode==='test'?'测试':'运行',file)
            assert.equal(output,ref.stdout,file+' '+mode)
            tests+=ref.tests.length
            comparisons++
        }
    }
    assert.deepEqual([comparisons,tests],[10,10])
    const bad='示例/反例.qm'
    const counter=run(sample(bad),{mode:'test'})
    assert.equal(counter.ok,false)
    assert.equal(counter.diagnostic.code,'E301')
    assert.equal(counter.diagnostic.line,5)
    assert.equal(counter.stdout,'反例  找零 36元 50元 结果 15元\n')
    // 原生版额外提供收缩与重放信息，随行版只报反例和诊断。这里比较相同的一行。
    const lines=invoke('测试',bad,[],counter.diagnostic)
    assert.ok(lines.split('\n').some(s=>s.replace(/^契墨  /,'')===counter.stdout.trimEnd()))

    const project='示例/小书房'
    const [clause]=blocks(file,'qmc')
    const spec=path.join(tmp,'借期.qmc')
    fs.writeFileSync(spec,clause)
    assert.match(invoke('守约',project,[spec]),/守约通过/)
    const report=JSON.parse(invoke('变更',project+'/原案.qm',[project,'借期','--明细',project+'/借阅.csv',
        '--严约',project+'/借期.qmc','--限改',project+'/只改教师.qmc','--json']))
    assert.equal(report.schema,'qimo/change/1')
    assert.equal(report.ok,true)
    assert.deepEqual(report.cardinality,{total:'4',resultChanged:'1',reasonOnly:'0',unchanged:'3'})
    assert.deepEqual(report.counts,{resultRegions:1,reasonRegions:0,records:4,resultRecords:1,reasonRecords:0})
    assert.deepEqual(report.changes,[{record:2,id:'J002',region:1}])
    assert.equal(report.regions[0].points,'1')
    console.log('通过  双语首页、六个规范示例、契约测试、五个拒绝例、四项句柄拒绝、找零反例和小书房变更记录，另核对',comparisons,'个入口',tests,'项测试')
} finally {
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4})
}
