// 只依赖 Node 内置模块。报告只作为待核对的 JSON 数据，禁止运行其中的样本。
// 可直接从规则声明复算变更，无须下载编译器或预编译的前端。
'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isDeepStrictEqual}=require('node:util')
const {compare,check,parse}=require('./核规/核验.cjs')
const {requireThat}=require('./核规/读表.cjs')
const sha=raw=>createHash('sha256').update(raw).digest('hex')
const usage='node 工具/独立核规.cjs 原稿.qm 新稿.qm 表名 [--限改 授权.qmc|--禁止改值|--禁止变化] [--严约 约定.qmc] [--明细 数据.csv] [--核对 变更单.json] [--json]\nnode 工具/独立核规.cjs 试判 表.qm 表名 参数...'
function load(file,max=4<<20){
    const stat=fs.lstatSync(file)
    requireThat(stat.isFile()&&stat.size<=max,'需要大小在限制内的普通文件 '+path.basename(file),'E402')
    const raw=fs.readFileSync(file)
    requireThat(raw.length<=max,'材料过大','E402')
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)
    return {text,file,name:path.basename(file),hash:sha(raw)}
}
function csv(raw){
    const text=raw.replace(/^\uFEFF/u,'')
    const rows=[]
    let i=0,cell='',quoted=false,closed=false,row=[]
    const put=()=>{row.push(cell);cell='';closed=false}
    const end=()=>{put();rows.push(row);row=[];requireThat(rows.length<=50001,'明细行数超限','E112')}
    while(i<text.length){
        const c=text[i++]
        if(quoted){
            if(c!=='"')cell+=c
            else if(text[i]==='"'){cell+='"';i++}
            else {quoted=false;closed=true}
        }else if(c===',')put()
        else if(c==='\r'||c==='\n'){
            if(c==='\r'&&text[i]==='\n')i++
            end()
        }else if(c==='"'&&!closed&&!cell)quoted=true
        else{requireThat(!closed&&c!=='"','无效的 CSV 引号','E112');cell+=c}
    }
    requireThat(!quoted,'CSV 引号未闭合','E112')
    if(row.length||closed||cell)end()
    return rows
}
function readReport(text){
    // 限制层数，拒绝重复字段。先验证 JSON 文法，第二遍只看字符串、结构符和字段名。
    const s=text.replace(/^\uFEFF/u,'')
    const object=JSON.parse(s)
    const stack=[]
    for(const match of s.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}[\]]/gu)){
        const c=match[0]
        if(c==='{'||c==='['){
            requireThat(stack.length<24,'报告嵌套过深','E403')
            stack.push(new Set())
        }else if(c==='}'||c===']')stack.pop()
        else if(match[1]){
            const name=JSON.parse(c.slice(0,-match[1].length)),keys=stack.at(-1)
            requireThat(!keys.has(name),'变更单字段重复','E403')
            keys.add(name)
        }
    }
    requireThat(object&&object.schema==='qimo/change/1'&&object.source,'需要 qimo/change/1 变更单','E403')
    return object
}
function projectHash(doc,mode){
    if(mode==='portable'){
        const json=JSON.stringify({main:doc.name,files:{[doc.name]:doc.text},locks:{}})
        return sha(json.replace(/[<>&\u2028\u2029]/gu,c=>'\\u'+c.codePointAt(0).toString(16).padStart(4,'0')))
    }
    if(mode==='desktop'){
        const files=[doc]
        const config=path.join(path.dirname(doc.file),'契墨.json')
        if(fs.existsSync(config))files.push(load(config))
        const rows=files.map(a=>Buffer.from(JSON.stringify(a.name)+' '+a.hash))
        return sha(rows.sort(Buffer.compare).join('\n')).toUpperCase()
    }
    return doc.hash
}
function verify(doc,a,b,expected,opts,files){
    const modes=new Map([
        ['两版项目与巡检使用相同的汇总方式，明细和约定取文件原始字节','desktop'],
        ['随行版工程的只读源码和锁 JSON、明细与约定文本的 UTF-8 内容','portable'],
        ['研习台中每份文本的 UTF-8 内容','lab'],
        ['标准输入中各份文本的 UTF-8 内容','stdio']
    ])
    const mode=modes.get(doc.source.scope)
    requireThat(mode,'无法识别来源，请使用两个独立规则文件','E403')
    const source={scope:doc.source.scope,oldSHA256:projectHash(a,mode),newSHA256:projectHash(b,mode),
        specSHA256:files.spec?.hash||'',csvSHA256:files.records?.hash||''}
    const isText=mode==='lab'||mode==='stdio'
    const regions=expected.regions.map(item=>({...item,
        oldAt:(isText?'原稿.qm':a.name)+':'+item.oldAt,
        newAt:(isText?'草稿.qm':b.name)+':'+item.newAt}))
    const gate=files.permit?'限改 · SHA-256 '+files.permit.hash:(opts.gate||'')
    const reference={schema:'qimo/change/1',ok:true,gate,...expected,regions,source}
    for(const [key,value] of Object.entries(reference)){
        if(!isDeepStrictEqual(value,doc[key])){
            let where=key
            if(Array.isArray(value)&&Array.isArray(doc[key])){
                const i=value.findIndex((v,i)=>!isDeepStrictEqual(v,doc[key][i]))
                where+=' 第 '+(i<0?value.length+1:i+1)+' 项'
            }
            throw Error('变更单与独立复算不符 '+where+' [E403]')
        }
    }
    requireThat(Object.keys(doc).length===Object.keys(reference).length,'变更单存在未识别字段','E403')
}
function main(argv){
    if(argv[0]==='--help'||argv[0]==='帮助'){console.log(usage);return}
    requireThat(argv.length>=3,usage,'E001')
    const [before,after,name,...args]=argv
    if(before==='试判'){
        const table=parse(load(after).text).tables.get(name)
        requireThat(table,'没有该表','E204')
        console.log(JSON.stringify(check(table,args)))
        return
    }
    const keys=new Map([['--明细','records'],['--严约','spec'],['--限改','permit'],['--核对','report']])
    const files={},opts={},seen=new Set()
    for(let i=0;i<args.length;i++){
        const flag=args[i]
        requireThat(!seen.has(flag),'选项重复','E001')
        seen.add(flag)
        if(flag==='--json')continue
        if(flag==='--禁止改值'||flag==='--禁止变化'){
            requireThat(!opts.gate,'限制选项互斥','E001')
            opts.gate=flag.slice(2)
            continue
        }
        requireThat(keys.has(flag)&&args[i+1]&&!args[i+1].startsWith('--'),usage,'E001')
        const key=keys.get(flag)
        files[key]=load(args[++i],key==='report'?32<<20:4<<20)
    }
    requireThat(!files.permit||!opts.gate,'限改与禁止改动不能一起用','E001')
    const old=load(before),fresh=load(after)
    if(files.permit)opts.permit=files.permit.text
    if(files.spec)opts.spec=files.spec.text
    if(files.records)opts.records=csv(files.records.text)
    const result=compare(old.text,fresh.text,name,opts)
    if(files.report)verify(readReport(files.report.text),old,fresh,result,opts,files)
    if(seen.has('--json')){
        console.log(JSON.stringify({schema:'qimo/rule-review/1',checkedReport:files.report?.hash||'',...result}))
        return
    }
    const c=result.cardinality
    console.log('独立核规通过',name,files.report?'变更单逐项相符':'已从源码复算')
    console.log('输入组合共',c.total,'种　结果变化',c.resultChanged,'　仅依据变化',c.reasonOnly,'　不变',c.unchanged)
    for(const region of result.regions)console.log('#'+region.index,region.condition,region.before,'→',region.after,region.points+' 种')
    for(const row of result.changes)console.log('第',row.record,'条',JSON.stringify(row.id),'区域 #'+row.region)
    if(files.report)console.log('变更单 SHA-256',files.report.hash)
}
if(require.main===module){
    try{main(process.argv.slice(2))}
    catch(error){console.error('独立核规未通过',error.message.slice(0,600));process.exitCode=1}
}
module.exports={csv,verify,readReport}
