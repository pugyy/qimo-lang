// 从 Windows 的契墨源码编译器构建四种终端编译器。随后由每种编译器独立重建全部四份。
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const targets = {'linux-x64':'qimoc-linux-x64','linux-arm64':'qimoc-linux-arm64','macos-arm64':'qimoc-macos-arm64',wasi:'qimoc.wasm'}
const sha = b=>createHash('sha256').update(b).digest('hex')
const [mode,inDir,other]=process.argv.slice(2)
if(mode==='--wasi'){
    const {WASI}=require('node:wasi')
    const w=new WASI({version:'preview1',args:['qimoc',...process.argv.slice(4)]})
    const mod=new WebAssembly.Module(fs.readFileSync(inDir))
    const imp=WebAssembly.Module.imports(mod)
    assert.ok(imp.every(x=>x.module==='wasi_snapshot_preview1' && x.kind==='function'))
    assert.deepEqual(imp.map(x=>x.name),['fd_write','fd_read','proc_exit','args_sizes_get','args_get','random_get'])
    const instance = new WebAssembly.Instance(mod,w.getImportObject())
    process.exitCode=w.start(instance)
    return
}
function command(bin,args,stdio,fail=false){
    const result=spawnSync(bin,args,{windowsHide:true,timeout:210000,maxBuffer:2<<20,stdio})
    if(result.error)throw result.error
    const log=bin+' '+args.join(' ')+'\n'+String(result.stderr||'').slice(0,500)
    assert.ok(!result.signal,log+' '+result.signal)
    assert.ok(fail?result.status>0:result.status===0,log+' '+result.status)
    return result.stderr
}
const here=process.platform+'-'+process.arch
let target=mode
if(mode==='铸端'){
    const tool=path.resolve(other)
    assert.ok(!fs.existsSync(inDir),'交付目录必须是新路径')
    fs.mkdirSync(inDir)
    for(const [arch,name] of Object.entries({源码:'qimoc-source.json',...targets})){
        command(tool,['铸端',path.resolve(inDir,name),'--目标',arch,'--内核',path.resolve('内核')],['ignore','inherit','pipe'])
    }
    target='wasi'
}
assert.ok(Object.hasOwn(targets,target),'用法 node 工具/端自举.cjs 铸端 新目录 Windows工具 | linux-x64|linux-arm64|macos-arm64|wasi 目录')
const dir=path.resolve(inDir)
const compiler=path.join(dir,targets[target])
const input=fs.readFileSync(path.join(dir,'qimoc-source.json'))
const material=JSON.parse(input)
assert.equal(material.main,'终端入口.qm')
assert.deepEqual(material.locks,{})
assert.ok(Object.keys(material.files).length>60)
assert.ok(Object.hasOwn(material.files,'网基.qm')&&Object.hasOwn(material.files,'基座.qm'))
for(const name of Object.keys(material.files)){
    assert.match(name,/^[\p{L}\p{Nd}]+\.qm$/u)
    if(name==='基座.qm')assert.equal(material.files[name],'函数 基座（） → 列表[文本] { 返回 [""] }\n')
    // 生成文件不受 Git 管理，必须从同一源码独立铸造，不能拿磁盘旧缓存或制品自身作比较。
    else if(name==='网基.qm')assert.equal(sha(Buffer.from(material.files[name])),sha(require('./源码铸网.cjs').runtime()),'源卷网基与当前低层源文件不一致')
    else assert.equal(sha(Buffer.from(material.files[name])),sha(fs.readFileSync(path.join('内核',name))),name+' 与提交中的源码不符')
}
console.log('源卷',Object.keys(material.files).length,'份',sha(input))
const isWasi=target==='wasi'
if(!isWasi){
    assert.equal(here,target==='macos-arm64'?'darwin-arm64':target)
    fs.chmodSync(compiler,0o700)
    if(here==='darwin-arm64')command('/usr/bin/codesign',['--verify','--strict',compiler],['ignore','ignore','pipe'])
}
const work=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-compiler-'))
function execute(args,bytes,expected){
    const src=path.join(work,'input')
    const dst=path.join(work,'output')
    fs.writeFileSync(src,bytes)
    const f=fs.openSync(src,'r')
    const g=fs.openSync(dst,'w')
    let err
    try{
        err=command(isWasi?process.execPath:compiler,isWasi?['--no-warnings',__filename,'--wasi',compiler,...args]:args,[f,g,'pipe'],!!expected)
    }finally{
        fs.closeSync(f)
        fs.closeSync(g)
    }
    const out=fs.readFileSync(dst)
    if(expected){
        assert.match(err.toString(),expected)
        assert.equal(out.length,0,'失败时不得把错误文字写进编译产物')
    }else assert.equal(err.length,0,err.toString().slice(0,500))
    return out
}
try{
    const text=fs.readFileSync('示例/整单出借.qm','utf8')
    const item=JSON.stringify({main:'整单出借.qm',files:{'整单出借.qm':text},locks:{}})
    assert.equal(JSON.parse(execute(['检查','--json'],text)).ok,true)
    for(const action of ['权限','严查','资源检查']){
        const pass=JSON.parse(execute([action,'--json','--工程'],item))
        assert.ok(pass.ok && pass.sources===1 && pass.permissions==='终端')
    }
    const loose='权限（文件）\n接 流 = 打开读流（“未打开”） 否则 错 { 终止（错） }\n关闭读流（流）\n'
    execute(['资源检查'],loose,/E302/)
    execute(['严查'],'输出（1）\n',/E304/)
    const proof=JSON.parse(execute(['体检','--json'],fs.readFileSync('示例/分支证明.qm')))
    assert.equal(proof.已证,1)
    assert.match(execute(['布局'],fs.readFileSync('示例/小书房/借期.qm')).toString(),/借期 3 行 4 格/)
    assert.match(execute(['格式'],'若 真 {\n输出（7）\n}\n').toString(),/\n    输出/)
    const read=name=>fs.readFileSync('示例/小书房/'+name,'utf8')
    const materials={旧:read('原案.qm'),新:read('借期.qm'),约:read('借期.qmc'),明细:read('借阅.csv'),限改:read('只改教师.qmc')}
    const diff=JSON.parse(execute(['变更','借期'],JSON.stringify(materials)))
    assert.ok(diff.ok && diff.name==='借期')
    const {compare}=require('./核规/核验.cjs')
    const {csv,verify}=require('./独立核规.cjs')
    const opts={spec:materials.约,permit:materials.限改,records:csv(materials.明细)}
    const source=text=>({hash:sha(Buffer.from(text))})
    verify(diff,source(materials.旧),source(materials.新),compare(materials.旧,materials.新,'借期',opts),opts,
        {permit:source(materials.限改),records:source(materials.明细),spec:source(materials.约)})
    assert.deepEqual(diff.cardinality,{total:'4',resultChanged:'1',reasonOnly:'0',unchanged:'3'})
    assert.deepEqual(diff.changes,[{record:2,id:'J002',region:1}])
    execute(['变更','借期','--禁止变化'],JSON.stringify(materials),/E001/)
    require('./刻印验收.cjs').checkStream(execute)
    const app=execute(['编译','--目标','wasi','--工程'],item)
    assert.ok(WebAssembly.validate(app))
    execute(['编译','--目标','wasi'],'单位 天\n单位 册\n输出（1天+2册）\n',/E107/)
    execute(['编译','--目标','linux-x64'],'输出（读取（“敏感.txt”））\n',/E305/)
    execute(['自举','--目标','wasi'],item,/E402/)
    for(const [dest,name] of Object.entries(targets)){
        const t=performance.now()
        const result=execute(['自举','--目标',dest],input)
        const expected=fs.readFileSync(path.join(dir,name))
        assert.ok(result.equals(expected),target+' 重建 '+dest+' 不一致 '+sha(result)+' '+sha(expected))
        console.log(target,'重建',dest,result.length,'字节',sha(result),Math.round(performance.now()-t),'ms')
    }
}finally{
    fs.rmSync(work,{recursive:true,force:true})
}
