// 只运行明确选择且受信的本地基准。每轮为每个实现另开一个进程，只计进程内工作负载。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const flags = ['--tool','--baseline','--qvm','--samples','--trusted-suite','--go','--out','--gate']
const opts = new Map()
for(let i=2;i<process.argv.length;i+=2){
    const key=process.argv[i], value=process.argv[i+1]
    assert.ok(flags.includes(key)&&!opts.has(key)&&value&&!value.startsWith('--'),'无效参数 '+key)
    opts.set(key,value)
}
const samples=Number(opts.get('--samples')||11), gate=Number(opts.get('--gate')||20)
assert.ok(Number.isInteger(samples)&&samples>=5&&samples<=101&&samples%2===1,'--samples 应为 5 至 101 的奇数')
assert.ok(Number.isFinite(gate)&&gate>0&&gate<=1000, '门限为百分数')
if(opts.has('--gate'))assert.ok(opts.has('--baseline'),'启用回退门槛时需提供 --baseline')
const file=path.resolve(opts.get('--trusted-suite')||path.join(__dirname,'基准','bench.json'))
const suite=JSON.parse(fs.readFileSync(file,'utf8'))
assert.equal(suite.schema,'qimo/bench-suite/1')
assert.ok(Array.isArray(suite.cases)&&suite.cases.length>0)
const resolve=p=>path.resolve(path.dirname(file),p)
const source=resolve(suite.source), ref=resolve(suite.reference)
const go=opts.has('--go')?path.resolve(opts.get('--go')):'go'
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const compilers=new Map()
if(opts.has('--qvm')) compilers.set('qvm',path.resolve(opts.get('--qvm')))
compilers.set('native',path.resolve(opts.get('--tool')||'qimo.exe'))
if(opts.has('--baseline')) compilers.set('baseline',path.resolve(opts.get('--baseline')))
const median=values=>values.slice().sort((x,y)=>x-y)[Math.floor(values.length/2)]
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-bench-'))
function run(exe,args) {
    const r=spawnSync(exe,args,{cwd:temp,windowsHide:true,timeout:180000,maxBuffer:2<<20,encoding:'utf8',
        env:{...process.env,CGO_ENABLED:'0',GOWORK:'off',GOTOOLCHAIN:'local',GOPROXY:'off'}})
    if (r.error)throw r.error
    if (r.status!==0||r.signal||r.stderr)throw Error(path.basename(exe)+' '+(r.stderr+r.stdout).slice(0,700))
    return r.stdout.trim()
}
function measure(exe,trial){
    const s=run(exe,trial.args)
    const m=/^(\S+)\s+([1-9][0-9]*)$/.exec(s)
    assert.ok(m,'应输出校验值与纳秒数，实际为 '+s.slice(0,120))
    assert.equal(m[1],trial.expected,trial.name+' '+path.basename(exe)+' 校验值错误')
    assert.ok(Number.isSafeInteger(Number(m[2])))
    return Number(m[2])
}
function benchmark(){
    const binaries=new Map()
    const report={schema:'qimo/bench/1',cpu:os.cpus()[0]?.model,platform:process.platform,arch:process.arch,
        go:run(go,['version']),warmups:1,unit:'ns',thresholdPercent:compilers.has('baseline')?gate:null,
        sha256:{suite:hash(file),source:hash(source),reference:hash(ref)},cases:[],ok:true}
    for(const [name,compiler] of compilers){
        const out=path.join(temp,name+'.exe')
        run(compiler,['构建',source,out])
        binaries.set(name,out)
        report.sha256[name+'Tool']=hash(compiler)
    }
    const goBinary=path.join(temp,'go-ref.exe')
    run(go,['build','-trimpath','-buildvcs=false','-o',goBinary,ref])
    binaries.set('go',goBinary)
    const names=Array.from(binaries.keys())
    for(const name of names)report.sha256[name+'Exe']=hash(binaries.get(name))
    const labels=new Set()
    for(const trial of suite.cases){
        const {name,args,expected}=trial
        assert.ok(typeof name==='string'&&name&&!labels.has(name))
        assert.ok(Array.isArray(args)&&args.every(x=>typeof x==='string')&&typeof expected==='string')
        labels.add(name)
        const raw=Object.fromEntries(names.map(k=>[k,[]]))
        const row={name,args,expected,raw,median:{},ok:true}
        for(const exe of binaries.values())measure(exe,trial)
        let rounds=samples
        for(let i=0;i<rounds;i++){
            // 轮转顺序，避免固定把某一实现排在 CPU 刚唤醒或刚完成另一重负载之后。
            for(let j=0;j<names.length;j++){
                const k=names[(i+j)%names.length]
                raw[k].push(measure(binaries.get(k),trial))
            }
            if(i+1===samples&&raw.baseline&&median(raw.native)>median(raw.baseline)*(1+gate/100))
                rounds=samples*3 // 初次超限追加两组。保留原样本，按全部样本重算。
        }
        for(const k of names)row.median[k]=median(raw[k])
        if(raw.baseline){
            row.changePercent=(row.median.native/row.median.baseline-1)*100
            row.ok=row.median.native*100<=row.median.baseline*(100+gate)
        }
        report.ok=report.ok&&row.ok
        report.cases.push(row)
        console.log(name,expected,'×'+rounds,names.map(k=>k+' '+(row.median[k]/1e6).toFixed(3)+' ms').join(' / '),
            raw.baseline?'相对基线 '+row.changePercent.toFixed(2)+'%':'',row.ok?'通过':'超限')
    }
    console.log(report.go,report.cpu)
    if(opts.has('--out'))fs.writeFileSync(opts.get('--out'),JSON.stringify(report,null,2)+'\n')
    if(!report.ok)process.exitCode=1
}
try{benchmark()}finally{fs.rmSync(temp,{recursive:true,force:true,maxRetries:4})}
