// 对照业务系统已经作出的决定。输入只来自标准输入，日报只含汇总和摘要。
// 请仅载入自行生成或已核实来源的刻印表。加载 Wasm 就是在本进程执行代码。
'use strict'
const {loadTable,RuleInputError}=require('../示例/跨语言嵌入/match.cjs')
const {createHash}=require('node:crypto')
const {parseArgs}=require('node:util')
const fs=require('node:fs'), path=require('node:path')
const hash=data=>createHash('sha256').update(data).digest('hex')
const hex=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const lineLimit=65536
class InputError extends Error {}
function ensure(cond,msg) { if(!cond) throw new InputError(msg) }
const blank=()=>({records:0,same:0,valueOnly:0,valueChanged:0,reasonOnly:0,invalid:0})
const fields=Object.keys(blank())
const clean=s=>typeof s==='string' && s.isWellFormed()
const exactKeys=(obj,keys)=>!!obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k))
function add(counts,delta) {
    for(const k of fields) {
        ensure(Number.isSafeInteger(delta?.[k]) && delta[k]>=0 && Number.isSafeInteger(counts[k]+delta[k]),'记录数无效或超出上限')
        counts[k]+=delta[k]
    }
    ensure(delta.records>0 && fields.slice(1).reduce((s,k)=>s+delta[k],0)===delta.records,'分类总数不等于记录数')
}
function dateNumber(day) {
    ensure(typeof day==='string' && /^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(day),'日期应为 YYYY-MM-DD')
    const t=Date.parse(day+'T00:00:00Z')
    ensure(Number.isFinite(t) && new Date(t).toISOString().slice(0,10)===day,'不存在的日期')
    return t/86400000
}
function localFile(name,limit) {
    const info=fs.lstatSync(name)
    ensure(info.isFile() && info.size>0 && info.size<=limit,'需要大小适当的普通文件')
    const raw=fs.readFileSync(name)
    ensure(raw.length===info.size,'请在输入文件停止修改后再核对')
    return raw
}

// 限制单行内存。过长或损坏的一行记一次 invalid，下一行从新边界开始。
async function* lines(stream) {
    const buf=Buffer.alloc(lineLimit)
    let size=0, tooLong=false, first=true
    function decode() {
        let s=null
        if(!tooLong) {
            try { s=utf8.decode(buf.subarray(0,size)) } catch {}
        }
        if(first && s?.startsWith('\uFEFF')) s=s.slice(1)
        first=false
        size=0
        tooLong=false
        return s
    }
    for await (const chunk of stream) {
        let start=0
        while(start<chunk.length) {
            const lf=chunk.indexOf(10,start)
            const end=lf<0?chunk.length:lf
            if(size+end-start>buf.length) tooLong=true
            if(!tooLong) size+=chunk.copy(buf,size,start,end)
            if(lf<0) break
            yield decode()
            start=lf+1
        }
    }
    if(size || tooLong) yield decode()
}

function classify(text,table) {
    if(text===null) return 'invalid'
    let row
    try { row=JSON.parse(text) } catch { return 'invalid' }
    if(!Array.isArray(row) || row.length<2 || row.length>3) return 'invalid'
    const [cells,value,reason]=row
    if(!Array.isArray(cells) || cells.length!==table.meta.inputs.length ||
       !cells.every(c=>clean(c) && c.length<=1024) ||
       !clean(value) || row.length===3 && !clean(reason)) return 'invalid'
    let got
    try { got=table.decide(...cells) }
    catch(e) {
        // 只把已知的数据拒绝计入 invalid，未知表错误使整次运行失败。
        if(e instanceof RuleInputError) return 'invalid'
        throw e
    }
    ensure(typeof got.value==='string' && typeof got.reason==='string','表的输出元数据无效')
    if(got.value!==value) return 'valueChanged'
    if(row.length===2) return 'valueOnly'
    return got.reason===reason?'same':'reasonOnly'
}
async function daily(filename,date,pin,stream) {
    dateNumber(date)
    const bytes=localFile(filename,32<<20)
    const candidate=hash(bytes)
    ensure(pin===undefined || hex(pin) && pin===candidate,'表摘要不符')
    const table=loadTable(bytes)
    const {abi,name,inputs,output,outputScale}=table.meta
    const signature=hash(JSON.stringify([abi,name,inputs,output,outputScale]))
    const counts=blank()
    for await (const line of lines(stream)) {
        ensure(Number.isSafeInteger(++counts.records),'记录数超出上限')
        counts[classify(line,table)]++
    }
    ensure(counts.records>0,'没有输入记录')
    return {schema:'qimo/pilot-day/1',date,candidate,signature,counts}
}

function summarize(dir) {
    ensure(fs.lstatSync(dir).isDirectory(),'请指定仅存放同一试点日报的目录')
    const names=fs.readdirSync(dir).filter(s=>s.toLowerCase().endsWith('.json')).sort()
    ensure(names.length>0,'目录中没有日报')
    const totals=blank(), versions=new Map(), days=[]
    let signature
    for (const name of names) {
        const day=JSON.parse(utf8.decode(localFile(path.join(dir,name),4096)))
        ensure(exactKeys(day,['schema','date','candidate','signature','counts']) &&
               day.schema==='qimo/pilot-day/1' && hex(day.candidate) && hex(day.signature) && exactKeys(day.counts,fields),'日报格式或摘要不符')
        const time=dateNumber(day.date)
        signature??=day.signature
        ensure(signature===day.signature,'规则名、输入或输出接口不同，不能合并')
        add(totals,day.counts)
        days.push({date:day.date,time,candidate:day.candidate,counts:day.counts})
    }
    days.sort((a,b)=>a.time-b.time)
    let previous=-1e9, shortRun=0, longestRun=0
    for(const day of days) {
        ensure(day.time!==previous,'同一日期出现多次，请先在受控环境合并当日输入')
        shortRun=day.time===previous+1?shortRun+1:1
        longestRun=Math.max(longestRun,shortRun)
        previous=day.time
        if(!versions.has(day.candidate))
            versions.set(day.candidate,{candidate:day.candidate,first:day.date,days:0,counts:blank()})
        const group=versions.get(day.candidate)
        group.last=day.date
        group.days++
        add(group.counts,day.counts)
    }
    const span=days.at(-1).time-days[0].time+1
    return {schema:'qimo/pilot-summary/1',signature,first:days[0].date,last:days.at(-1).date,
        recordedDays:days.length,missingDays:span-days.length,longestRun,counts:totals,versions:[...versions.values()]}
}

async function main() {
    const string={type:'string'}
    const {values:v,positionals:args,tokens}=parseArgs({allowPositionals:true,tokens:true,
        options:{'日期':string,'摘要':string,'输出':string,'严格':{type:'boolean'}}})
    const [mode,src]=args
    const opts=tokens.filter(t=>t.kind==='option').map(t=>t.name)
    ensure(opts.length===new Set(opts).size && args.length===2 && src && v.输出 &&
        (mode==='核对' && v.日期 || mode==='汇总' && v.日期===undefined && v.摘要===undefined),
        '用法  核对 规则.wasm --日期 YYYY-MM-DD [--摘要 sha256] --输出 新日报.json [--严格]，或 汇总 日报目录 --输出 新汇总.json [--严格]')
    ensure(!fs.existsSync(v.输出),'输出文件已存在')
    if(mode==='汇总') {
        const parent=fs.realpathSync(path.dirname(path.resolve(v.输出)))
        const inside=path.relative(fs.realpathSync(src),parent)
        ensure(path.isAbsolute(inside) || inside==='..' || inside.startsWith('..'+path.sep),'请将汇总放在日报目录之外')
    }
    ensure(path.extname(v.输出).toLowerCase()==='.json','输出文件名需要以 .json 结尾')
    const report=mode==='核对'?await daily(src,v.日期,v.摘要,process.stdin):summarize(src)
    fs.writeFileSync(v.输出,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600})
    process.stdout.write(JSON.stringify(report.counts)+'\n')
    if(v.严格 && report.counts.records!==report.counts.same) process.exitCode=2
}

module.exports={daily,summarize}
if(require.main===module) main().catch(err=>{
    // 不回显输入、命令行参数或程序输出。
    process.stderr.write((err instanceof InputError ? err.message : '试点核对失败，请检查选项、刻印表和文件格式')+'\n')
    process.exitCode=1
})
