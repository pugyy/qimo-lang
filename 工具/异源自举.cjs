// 在仓库根目录运行。独立从源码铸造 x64 与 WebAssembly 基座和 Windows 编译器。
// Windows 再用它重编自身和随附工具，直到最后一步才读取待比对的现有制品。
'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const {build,readSources}=require('./ddc/build.cjs')
const {sum}=require('./ddc/host.cjs')
const opts=new Map()
for(let i=2;i<process.argv.length;i++){
    const key=process.argv[i]
    if(opts.has(key)||!['--seed-only','--compare','--export','--report'].includes(key))throw Error('未知或重复选项 '+key)
    if(key==='--seed-only')opts.set(key,true)
    else{
        if(!process.argv[i+1]||process.argv[i+1].startsWith('--'))throw Error('缺少路径 '+key)
        opts.set(key,path.resolve(process.argv[++i]))
    }
}
const only=opts.has('--seed-only')||process.platform!=='win32'
const root=path.resolve('内核')
const work=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-ddc-'))
const file=name=>path.join(work,name)
const write=(name,data)=>fs.writeFileSync(file(name),data,{flag:'wx'})
const read=name=>fs.readFileSync(file(name))
function identical(a,b,name){
    if(!a.equals(b))throw Error('异源重建不一致 '+name+' '+sum(a)+' / '+sum(b))
}
function invoke(exe,args){
    const r=spawnSync(file(exe),args,{cwd:work,timeout:180000,windowsHide:true,encoding:'utf8',maxBuffer:2<<20})
    if(r.error)throw r.error
    if(r.status!==0||r.signal)throw Error(exe+' '+args.join(' ')+' '+(r.stderr+r.stdout).slice(0,950))
}
function main(){
    const files=readSources(root)
    const {runtime,web,compiler}=build(files)
    const report={schema:'qimo/bootstrap/1',host:process.platform+'-'+process.arch,node:process.version,
        seed:{native:sum(runtime),web:sum(web),qmcc:sum(compiler)},secondPass:!only,outputs:{}}
    const names=['qmcc.exe']
    if(!only){
        // 只落地这次读入的内核和独立生成的两个基座。所有路径在新的临时目录内。
        fs.mkdirSync(file('内核/本机'),{recursive:true})
        for(const [name,data] of files){
            if(name==='C:/seed/qmcc.exe')continue
            const part=name.slice('C:/seed/'.length)
            if(!/^(本机\/)?[^:/\\]+\.(qm|ico)$/u.test(part))throw Error('内核路径异常')
            write('内核/'+part,data)
        }
        write('first.exe',compiler)
        invoke('first.exe',['内核/编译器.qm','qmcc.exe'])
        identical(read('qmcc.exe'),compiler,'编译器第二代')
        invoke('qmcc.exe',['铸基','内核/本机/运行库.qm','第二代基座.qm'])
        invoke('qmcc.exe',['铸网','内核/本机','第二代网基.qm'])
        identical(read('第二代基座.qm'),runtime,'本机运行库第二代')
        identical(read('第二代网基.qm'),web,'WASI 运行库第二代')
        invoke('qmcc.exe',['铸具','内核/开发器.qm','qimo.exe'])
        invoke('qmcc.exe',['铸具','内核/工作台.qm','契墨工作台.exe','--窗口'])
        names.push('qimo.exe','契墨工作台.exe')
        console.log('通过  异源种子与第二代编译器、两个运行库逐字节一致')
    }else write('qmcc.exe',compiler)
    for(const name of names){
        const data=read(name)
        report.outputs[name]=sum(data)
        if(opts.has('--compare'))identical(data,fs.readFileSync(path.join(opts.get('--compare'),name)),name)
    }
    if(opts.has('--compare'))console.log('通过  与指定成品一致',names.join('、'))
    if(opts.has('--export')){
        const dir=opts.get('--export')
        fs.mkdirSync(dir)
        for(const name of names)fs.copyFileSync(file(name),path.join(dir,name),fs.constants.COPYFILE_EXCL)
        fs.writeFileSync(path.join(dir,'基座.qm'),runtime,{flag:'wx'})
        fs.writeFileSync(path.join(dir,'网基.qm'),web,{flag:'wx'})
    }
    if(opts.has('--report'))fs.writeFileSync(opts.get('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
}
try{main()}finally{fs.rmSync(work,{recursive:true,force:true,maxRetries:4})}
