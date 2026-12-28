// 只从受信任的 .qm 构造随行编译器。源码读取和运行时宿主均限定在与异源自举相同的虚拟目录中。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {gunzipSync} = require('node:zlib')
const {readSources} = require('./ddc/build.cjs')
const {lower} = require('./ddc/lower.cjs')
const {host,helpers,sum} = require('./ddc/host.cjs')
const root=path.resolve(__dirname,'..')

function buildWeb(runtimeOnly){
    const files=readSources(path.join(root,'内核')),prefix='C:/seed/'
    function stage(file,main){
        const target=prefix+file
        const {source}=lower(n=>{
            if(n==='编译器.qm')return main
            if(n==='基座.qm')return ''
            if(!/^[\p{L}\p{Nd}_]+\.qm$/u.test(n)||!files.has(prefix+n))throw Error('缺少受信源码 '+n)
            return files.get(prefix+n).toString('utf8')
        })
        // 与异源自举相同，仅解释仓库自身的引导模块。不能接受用户指定的入口。
        const F=host(files,[],target)
        new Function('F','H',source)(F,helpers)
        const bytes=files.get(target)
        if(!bytes?.length)throw Error('未生成 '+file)
        console.log(file,bytes.length,sum(bytes))
        return bytes
    }
    const runtime=stage('网基.qm','引入 “核心.qm”\n引入 “网座构建.qm”\n铸网座（“C:/seed/本机”，“C:/seed/网基.qm”）')
    if(runtimeOnly)return runtime
    const data=stage('front.wasm','引入 “核心.qm”\n引入 “造网.qm”\n写字节（“C:/seed/front.wasm”，研习前端（“C:/seed”））')
    if(data.length>32<<20||!WebAssembly.validate(data))throw Error('随行编译器尺寸或格式不符')
    return data
}

function runtime(){return buildWeb(true)}
function frontend(){return buildWeb(false)}

function checkHTML(name,data){
    const html=fs.readFileSync(name,'utf8')
    const tags=[...html.matchAll(/id="compiler" data-hash="([a-f0-9]{64})">([A-Za-z0-9+/=]+)<\/script>/g)]
    if(tags.length!==1||sum(data)!==tags[0][1])throw Error('离线页编译器摘要不一致')
    const packed=Buffer.from(tags[0][2],'base64')
    if(packed.toString('base64')!==tags[0][2]||!gunzipSync(packed,{maxOutputLength:32<<20}).equals(data))
        throw Error('离线页和独立构建的前端字节不一致')
    console.log('通过  原生构建的离线页和异源随行编译器逐字节一致')
}

if(require.main===module){
    const [op,name,...more]=process.argv.slice(2)
    if(more.length||!((op==='--generate'&&!name)||(op==='--check-html'&&name)))
        throw Error('node 工具/源码铸网.cjs --generate | --check-html 研习台.html')
    const bytes=frontend()
    if(op==='--check-html')checkHTML(name,bytes)
    else{
        const out=path.join(root,'portable','front.wasm')
        const tmp=out+'.'+process.pid+'.tmp'
        fs.writeFileSync(tmp,bytes,{flag:'wx'})
        try{fs.renameSync(tmp,out)}finally{fs.rmSync(tmp,{force:true})}
    }
}
module.exports={frontend,runtime,checkHTML}
