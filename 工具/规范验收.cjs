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

// 命令名和示例始终是契墨源码。--en 只切换说明、分组和诊断，不能改变参数与权限。
function bilingual() {
    const readJSON=(...args)=>JSON.parse(invoke(args[0],args[1],args.slice(2).concat('--json')))
    const version=JSON.parse(invoke('版本','--json'))
    const embedded=version.schema==='qimo/portable/1'
    assert.ok(embedded||version.schema==='qimo/version/1')
    const base=readJSON('说明','目录')
    const en=readJSON('说明','目录','--en')
    const terms=readJSON('说明','内置','--en')
    const ref=sample('docs/reference.en.md')
    assert.equal(en.schema,'qimo/reference/1')
    assert.equal(en.items.length,391)
    assert.equal(new Set(en.items.map(t=>t.name)).size,en.items.length)
    assert.equal(base.items.length,en.items.length)
    assert.deepEqual(terms,en.items.map(t=>t.summary))
    for(const [i,item] of en.items.entries()) {
        const orig=base.items[i]
        assert.deepEqual({...item,summary:orig.summary},orig)
        const [usage,note,...more]=item.summary.split('   ')
        assert.ok(usage && !more.length && /^[A-Z].*\.$/.test(note),item.name)
        assert.notEqual(item.summary,orig.summary)
        const escaped=note.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
        assert.ok(ref.includes('| `'+item.name+'` | `'+usage+'` | '+escaped+' |'),item.name)
    }
    for(const key of ['分摊','字节摘要','失败还原','事务','测试','分支','布尔']) {
        const term=en.items.find(t=>t.name===key)
        assert.equal(readJSON('说明',key,'--en'),term.summary,key)
    }
    assert.match(invoke('--en','说明',['分摊']),/weight/i)
    for (const name of ['说明','版本','则','因','未满','需要','在','限时']) {
        assert.equal(readJSON('说明',name,'--词目','--en'),en.items.find(t=>t.name===name).summary)
        if(name==='说明'||name==='版本') {
            assert.deepEqual(readJSON('说明',name),readJSON('帮助',name))
            assert.deepEqual(readJSON('说明',name,'--en'),readJSON('帮助',name,'--en'))
        }
    }
    // 程序实参中的帮助、语言和 JSON 标记必须原样送给程序。
    const echo=path.join(tmp,'原样.qm')
    fs.writeFileSync(echo,'输出（拼接（参数（），“/”））\n')
    assert.equal(invoke('运行',echo,['--','--help','--en','--json']),'--help/--en/--json\n')
    const source=sample('docs/commands.en.md')
    const menu=readJSON('帮助','--en'),cn=readJSON('说明','命令')
    assert.equal(menu.length,embedded?52:80)
    assert.equal(cn.length,menu.length)
    assert.deepEqual(menu,readJSON('说明','命令','--en'))
    assert.deepEqual(menu,readJSON('--en','--help'))
    assert.deepEqual(readJSON('说明','包','--en'),menu.filter(t=>t.category==='Packages and signed registries'))
    assert.equal(new Set(menu.map(t=>t.category)).size,7)
    for(const list of [menu,cn]) {
        const sections=list.filter((item,i)=>!i||list[i-1].category!==item.category)
        assert.equal(sections.length,7,'同一类别不应在帮助中拆分成两组')
        for(const name of ['新建','制包','装包','列包'])assert.ok(list.some(t=>t.name===name),name)
    }
    for(const [i,item] of menu.entries()) {
        const orig=cn[i]
        assert.deepEqual({...item,category:orig.category,description:orig.description},orig)
        assert.match(item.description,/^[A-Z].*\.$/)
        assert.ok(source.includes('## '+item.category+'\n'))
        assert.ok(source.includes(item.description),item.name)
    }
    const imprint=menu.find(item=>item.name==='刻印')
    assert.deepEqual(readJSON('帮助','刻印','--en'),imprint)
    assert.deepEqual(readJSON('说明','刻印','--en'),imprint)
    assert.deepEqual(readJSON('刻印','--help','--en'),imprint)
    assert.deepEqual(readJSON('--en','帮助','测试'),menu.find(item=>item.name==='测试'))
    assert.match(invoke('帮助','变更',['--en']),/--限改/)
    if(!embedded) {
        const travel=readJSON('帮助','--随行','--en')
        assert.equal(travel.length,52)
        assert.ok(travel.every(t=>source.includes(t.description)))
        assert.deepEqual(readJSON('帮助','构建','--随行','--en'),travel.find(t=>t.name==='构建'))
    }
    for(const args of [['说明','分摊','--en','--en'],['--en','帮助','刻印','--en'],
                       ['帮助','--en','--json','--json'],['帮助','未知入口','--en'],
                       ['说明','--词目'],['说明','版本','--词目','--词目'],['说明','E301','--词目']]) {
        const r=spawnSync(tool,args,{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000})
        if(r.error)throw r.error
        assert.ok(r.status>0 && (r.stderr+r.stdout).includes('E001'),args.join(' '))
    }
    console.log('通过  英文词目',en.items.length,'命令',menu.length,'分组、签名、权限、别名和拒绝例')
}

// 直接消费英文手册的单包示例，核对四种模板及首次安装流程。
function starters(guide) {
    const app=path.join(tmp,'Clamp App 𠮷')
    const policy=path.join(tmp,'借阅 𠮷')
    const manifest=file=>JSON.parse(fs.readFileSync(path.join(file,'契墨.json'),'utf8'))
    for(const [file,options] of [[app,[]],[policy,['规则']],[path.join(tmp,'问候'),['窗口']],[path.join(tmp,'反馈'),['判表']]]) {
        invoke('新建',file,options)
        assert.deepEqual(manifest(file),{名称:path.basename(file),入口:'主程序.qm'})
        invoke('检查',file)
        if(options[0]!=='窗口')assert.match(invoke('测试',file),/通过/)
    }
    for(const name of ['主程序.qm','原案.qm','借期.qm','借期.qmc','只改教师.qmc','借阅.csv']) {
        assert.equal(normalized(fs.readFileSync(path.join(policy,name),'utf8')),sample('示例/小书房/'+name),name)
    }
    const output=invoke('运行',policy)
    assert.equal(output,invoke('运行','示例/小书房'))
    const here=f=>path.join(policy,f)
    const review=path.join(tmp,'changes.html')
    invoke('变更',here('原案.qm'),[policy,'借期','--明细',here('借阅.csv'),'--严约',here('借期.qmc'),
        '--限改',here('只改教师.qmc'),'--报告',review])
    assert.match(fs.readFileSync(review,'utf8'),/J002/)
    // Linux 和 macOS 的新用户只下载一个随行文件即可从模板构建本机终端程序。
    if(process.platform==='linux'||process.platform==='darwin') {
        const program=path.join(tmp,'library-cli')
        invoke('构建',policy,[program])
        const r=spawnSync(program,[],{cwd:tmp,encoding:'utf8',timeout:30000,maxBuffer:1<<20})
        if(r.error)throw r.error
        assert.equal(r.signal,null)
        assert.equal(r.status,0,r.stderr)
        assert.equal(r.stderr,'')
        assert.equal(normalized(r.stdout),output)
    }
    const pack=path.join(tmp,'取整.qmp')
    invoke('制包','扩展/取整.qm',['1.0.0',pack])
    invoke('装包',app,[pack])
    assert.match(invoke('列包',app),/取整\.qm +1\.0\.0 +[a-f0-9]{64}/)
    assert.equal(guide.length,3)
    fs.writeFileSync(path.join(app,'主程序.qm'),guide[2])
    invoke('锁定',app)
    invoke('核包',app)
    assert.equal(invoke('运行',app),'50\n')
    console.log('通过  命令行、判表、规则和窗口四种模板，英文手册制包、装包、列包、锁定、核包及实际运行')
}

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-doc-'))
try {
    bilingual()
    const zh=blocks('README.md','text')
    const en=blocks('README.en.md','qm')
    const guide=blocks('docs/guide.en.md','qm')
    starters(guide)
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
