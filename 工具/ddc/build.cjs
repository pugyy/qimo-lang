// 从可读内核产生第一个自举编译器。进程不启动任何外部编译器。
'use strict'
const fs=require('node:fs'),path=require('node:path')
const {lower}=require('./lower.cjs')
const {host,helpers,sum}=require('./host.cjs')
const virtual='C:/seed/'
function readSources(kernel){
    const files=new Map()
    for(const prefix of ['','本机/']){
        const dir=path.join(kernel,prefix)
        if(!fs.lstatSync(dir).isDirectory())throw Error('内核源码目录无效')
        for(const file of fs.readdirSync(dir,{withFileTypes:true})){
            if(!file.isFile()||['基座.qm','网基.qm'].includes(file.name))continue
            if(!file.name.endsWith('.qm')&&file.name!=='契墨印.ico')continue
            files.set(virtual+prefix+file.name,fs.readFileSync(path.join(dir,file.name)))
        }
    }
    return files
}
function build(files){
    function phase(name,args){
        const out=virtual+name
        const read=name=>{
            if(!/^[\p{L}\p{Nd}_]+\.qm$/u.test(name))throw Error('不支持的引入路径 '+name)
            // 第一步只铸造运行库，基座既不是输入也不参与执行。
            if(name==='基座.qm'&&!files.has(virtual+name))return ''
            const source=files.get(virtual+name)
            if(!source)throw Error('缺少受信源码 '+name)
            return source.toString('utf8')
        }
        const {source,files:count,definitions}=lower(read)
        const fn=host(files,[...args,out],out)
        // 只执行此仓库的受信引导源码。不是装载第三方程序的沙箱。
        const run=new Function('F','H',source)
        run(fn,helpers)
        if(!files.has(out))throw Error('引导程序没有生成 '+name)
        const bytes=files.get(out)
        console.log(name,count+' 个模块',definitions+' 个定义',bytes.length,'字节',sum(bytes))
        return bytes
    }
    const runtime=phase('基座.qm',['铸基',virtual+'本机/运行库.qm'])
    const web=phase('网基.qm',['铸网',virtual+'本机'])
    const compiler=phase('qmcc.exe',[virtual+'编译器.qm'])
    return {runtime,compiler,web}
}
module.exports={build,readSources}
