// 可复现的跨后端差分。每个编号产生一个独立函数、输入和参考值，批量编译只为摊薄启动成本。
// 默认核对原生、WASI、独立 BigInt 求值。提供 --qvm 后再核对历史 QVM 1.1 的共同语法。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {WASI} = require('node:wasi')
const argv = process.argv.slice(2)
function value(key, fallback) {
    const i = argv.indexOf(key)
    if (i < 0) return fallback
    if (!argv[i+1] || argv[i+1].startsWith('--')) throw Error('缺少选项值 ' + key)
    return argv[i+1]
}
function integer(key, fallback, low, high) {
    const n = Number(value(key,fallback))
    if (!Number.isSafeInteger(n) || n < low || n > high) throw Error('选项越界 ' + key)
    return n
}
const tool = path.resolve(value('--tool','qimo.exe'))
const portable=argv.includes('--portable')
const local=({'darwin-arm64':'macos-arm64','linux-x64':'linux-x64','win32-x64':'windows-x64','linux-arm64':'linux-arm64'})[process.platform+'-'+process.arch]
if(!local || !portable && local!=='windows-x64')throw Error('随行工具请指定 --portable，原生开发工具需要 Windows x64')
// 随行 Linux ARM64 与 Windows 仅在本机运行 WASI，终端原编只覆盖对应的两种目标。
const runNative=!portable || local==='linux-x64' || local==='macos-arm64'
const runWasi=!portable || !runNative
const report=value('--report','')
const vm = value('--qvm',portable?'':process.env.QIMO_QVM || '')
const targets=[...(vm?['QVM-1.1']:[]),...(runNative?[local]:[]),...(runWasi?['WASI']:[]),'BigInt']
const seed = integer('--seed',20261227,1,0xffffffff)
const count = integer('--count',1024,1,1000000)
const start = integer('--start',0,0,1000000000)
const batch = integer('--batch',128,1,512)
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-diff-'))
const file = name=>path.join(temp,name)
const digest = createHash('sha256'), programDigest = createHash('sha256')
const output = str=>str.toString('utf8').replaceAll('\r\n','\n')
function run(binary, args) {
    const r = spawnSync(binary,args,{timeout:120000, windowsHide:true, cwd:temp, maxBuffer:16<<20})
    if (r.error) throw r.error
    if (r.status !== 0 || r.signal || r.stderr.length)
        throw Error(path.basename(binary)+' '+args.join(' ')+' ['+r.status+'] '+output(r.stderr).slice(0,1500)+output(r.stdout).slice(0,500))
    return output(r.stdout)
}
function wasi(module) {
    const dest = file('result.txt'), err = file('err.txt')
    const stdout = fs.openSync(dest,'w'), stderr = fs.openSync(err,'w')
    let code
    try {
        const w = new WASI({version:'preview1',returnOnExit:true,stdout,stderr,args:['qimo']})
        code = w.start(new WebAssembly.Instance(module,{wasi_snapshot_preview1:w.wasiImport}))
    } finally { fs.closeSync(stdout); fs.closeSync(stderr) }
    if (code!==0 || fs.statSync(err).size) throw Error('WASI '+code+' '+fs.readFileSync(err,'utf8').slice(0,1200))
    return output(fs.readFileSync(dest))
}
function make(id) {
    let state = (seed ^ Math.imul(id+1,0x9e3779b1))>>>0
    function pick(n) {
        state=(state+0x6d2b79f5)>>>0
        let v=Math.imul(state^(state>>>15),1|state)
        v^=v+Math.imul(v^(v>>>7),61|v)
        return ((v^(v>>>14))>>>0)%n
    }
    const x = BigInt(pick(20001)-10000), y = BigInt(pick(19999)-9999)
    function gen(depth) {
        if (depth===0) {
            const k=BigInt(pick(301)-150)
            return [['甲',x],['乙',y],['（'+k+'）',k]][pick(3)]
        }
        const [a,u]=gen(depth-1),[b,v]=gen(pick(depth))
        const c=BigInt(pick(15)+1)
        // 非零小除数。所有中间算术在 int64 范围内。独立 BigInt 除法向零取整。
        switch(pick(6)) {
            case 0:return ['（'+a+' + '+b+'）',u+v]
            case 1:return ['（'+a+' - '+b+'）',u-v]
            case 2:return ['（'+a+' × '+c+'）',u*c]
            case 3:return ['（'+a+' % '+c+'）',u%c]
            case 4:return ['整除（'+a+'，'+c+'）',u/c]
            default:return ['（0 - '+a+'）',-u]
        }
    }
    const [a,u]=gen(2+pick(3)),[b,v]=gen(1+pick(3))
    const n=pick(7)+1, limit=BigInt(pick(199)-99)
    let code,result
    switch(id%8) {
        case 0:
            code='返回 '+a+' + '+b; result=u+v; break
        case 1:
            code='若 '+a+' < '+b+' 且 甲 ≠ 乙 { 返回 '+a+' }\n    返回 '+b
            result=u<v && x!==y ? u:v; break
        case 2:
            code='令 表 = ['+a+'，'+b+'，甲，乙]\n    返回 表['+(n%4)+'] + 长度（表）'
            result=[u,v,x,y][n%4]+4n; break
        case 3:
            code='令 可变 合计 = '+a+'\n    遍历 序号 在 范围（0，'+n+'） { 合计 = 合计 + 序号 + '+b+' }\n    返回 合计'
            result=u+BigInt(n)*v+BigInt(n*(n-1)/2); break
        case 4:
            code='令 钱 = '+a+' × 1元\n    返回 数量（钱 - '+b+' × 1元）'; result=u-v; break
        case 5:
            code='令 值 = '+a+'\n    若 值 == 0 或 整除（'+b+'，值） > '+limit+' { 返回 甲 }\n    返回 乙'
            result=u===0n || v/u>limit?x:y; break
        case 6:
            code='令 可变 表 = ['+a+'，'+b+']\n    令 原 = 表\n    置（表，0，乙）\n    返回 原[0] + 表[0] - 表[1]'
            result=u+y-v; break
        default:
            code='令 标签 = “墨🙂契”\n    返回 '+a+' + 长度（标签） + '+b; result=u+3n+v
    }
    const name='样本'+id
    const contract = id%3===0 ? '\n    要求 甲 ≥ -10000 且 乙 < 10000\n    保证 结果 == '+result+'\n' : ' '
    const body='函数 '+name+'（甲：整数，乙：整数） → 整数'+contract+'{\n    '+code+'\n}\n'
    return {body,call:'输出（'+name+'（'+x+'，'+y+'））\n', expected:String(result)}
}
function compare(name,actual,expected,base) {
    if (actual===expected) return
    const rows=actual.split('\n'), refs=expected.split('\n')
    let i=0
    while (i<refs.length && rows[i]===refs[i]) ++i
    throw Error(name+' 与参考值不符，样本 '+(base+i)+'，期望 '+refs[i]+'，实际 '+rows[i]+'。单项重放 --seed '+seed+' --start '+(base+i)+' --count 1')
}
let offset=start
try {
    for (;offset<start+count;offset+=batch) {
        const samples=Array.from({length:Math.min(batch,start+count-offset)},(_,j)=>make(offset+j))
        const qm=file('样本.qm'), wasm=file('样本.wasm'), exe=file('样本'+offset+(local==='windows-x64'?'.exe':''))
        const input='单位 元\n'+samples.map(s=>s.body).join('')+samples.map(s=>s.call).join('')
        const expected=samples.map(s=>s.expected).join('\n')+'\n'
        for(const s of samples) programDigest.update(s.body).update(s.call)
        fs.writeFileSync(qm,input)
        if (vm) compare('QVM 1.1',run(path.resolve(vm),['运行',qm]),expected,offset)
        if (runNative) {
            run(tool,portable?['原编',qm,exe,'--目标',local]:['构建',qm,exe])
            compare(local,run(exe,[]),expected,offset)
            fs.unlinkSync(exe)
        }
        if (runWasi) {
            run(tool,['网编',qm,wasm])
            compare('WASI',wasi(new WebAssembly.Module(fs.readFileSync(wasm))),expected,offset)
            fs.unlinkSync(wasm)
        }
        digest.update(expected)
        if ((offset-start+batch)%(batch*50)===0) console.log('已核对',Math.min(count,offset-start+batch))
    }
    const hash = name=>createHash('sha256').update(fs.readFileSync(name)).digest('hex')
    const proof={schema:'qimo/differential/1',seed,start,count,batch,tool:hash(tool),qvm:vm?hash(path.resolve(vm)):null,targets,
        sourceSHA256:programDigest.digest('hex'),resultSHA256:digest.digest('hex')}
    if(report)fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'})
    console.log(JSON.stringify(proof))
} catch(e) {
    console.error('重放当前批次 '+(portable?'--portable ':'')+'--seed '+seed+' --start '+offset+' --batch '+batch+' --count '+Math.min(start+count-offset,batch))
    throw e
} finally { fs.rmSync(temp,{force:true,recursive:true}) }
