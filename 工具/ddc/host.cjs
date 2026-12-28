// 独立引导宿主。只传入由外层装入的源码和图标。引导程序的文件读写全在内存中。
'use strict'
const path=require('node:path').win32
const {isDeepStrictEqual}=require('node:util')
const {createHash}=require('node:crypto')
const lexer=require('./scan.cjs')
const err=s=>{throw Error(s)}
const ok=value=>({ok:true,value})
const fail=error=>({ok:false,error})
const attempt=fn=>{try{return ok(fn())}catch(e){return fail(e.message)}}
const sum=b=>createHash('sha256').update(b).digest('hex')
const big=x=>BigInt.asIntN(64,x)
const int=x=>typeof x==='bigint'&&big(x)!==x?err('整数越界'):x
const shift=(x,n,left)=>n<0n||n>=64n?err('移位范围错误'):big(left?x<<n:x>>n)
const eq=(a,b)=>a===b||typeof a==='object'&&isDeepStrictEqual(a,b)
const cmp=(a,b)=>a<b?-1:a>b?1:0
const keys=map=>Array.from(map.keys()).sort(cmp)
const pair=/[\uD800-\uDFFF]/
const chars=s=>typeof s==='string'&&pair.test(s)?Array.from(s):s
const len=s=>BigInt(s instanceof Map?s.size:chars(s).length)
const hex=b=>b.toString('hex').toUpperCase()
const bytes=x=>{
    if(typeof x!=='string'||x.length%2||/[^a-f0-9]/i.test(x))err('十六进制表示错误')
    return Buffer.from(x,'hex')
}
const data=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b)
function at(v,i){
    if(v instanceof Map)return v.has(i)?ok(v.get(i)):fail('缺值')
    const seq=chars(v)
    if(i<0n||i>=seq.length)err('下标 '+i+' 越界，长度 '+seq.length)
    return seq[Number(i)]
}
function section(v,pos,n){
    const seq=chars(v)
    if(pos<0n||n<0n||pos+n>seq.length)err('截取越界 '+pos+'+'+n+' / '+seq.length)
    const part=seq.slice(Number(pos),Number(pos+n))
    return typeof v==='string'&&typeof part!=='string'?part.join(''):part
}
function encode(n,size,le){
    const b=Buffer.alloc(8)
    b.writeBigInt64LE(big(n))
    const v=b.subarray(0,Number(size))
    return hex(le?v:v.reverse())
}
function readLE(s,off,n){
    let v=0n
    const b=bytes(section(s,2n*off,2n*n))
    for(let i=b.length-1;i>=0;i--)v=(v<<8n)+BigInt(b[i])
    return big(v)
}
// 只有列表和字典可写。赋值、结构字段与遍历创建共享标记，首次写时分离。
const shared=new WeakSet()
function share(v){
    if(Array.isArray(v)||v instanceof Map)shared.add(v)
    return v
}
function write(kind,v,a,b){
    if(shared.has(v))v=Array.isArray(v)?v.slice():new Map(v)
    if(kind==='追加')v.push(share(a))
    else if(kind==='置'&&!(v instanceof Map)){
        if(a<0n||a>=v.length)err('置下标越界')
        v[Number(a)]=share(b)
    }else if(kind==='记入'||kind==='置')v.set(a,share(b))
    else err('未知的写入')
    return v
}
function* each(v,two){
    share(v)
    if(v instanceof Map){
        for(const key of keys(v))yield two?[key,share(v.get(key))]:key
    }else{
        let i=0n
        for(const item of v)yield two?[i++,share(item)]:share(item)
    }
}
const helpers={at,share,write,each,eq,int,shift,list:(...args)=>args.map(share),
    change:(obj,k,v)=>({...obj,[k]:share(v)}),
    assert:(value,where)=>{if(!value)err(where+' 断言失败')}}
// IB stores the body's logical width in bytes. Inline constants occupy seven
// logical bytes each, including in nested functions. Keep the bootstrap
// implementation independent of the producer in 内核/本机/字节.qm.
function closureEnd(text,at){
    const size=text.slice(at+16,at+24)
    if(!text.startsWith('IB00000000000000',at)||!/^[0-9A-Fa-f]{8}$/.test(size))err('闭包头无效 [E510]')
    const start=at+24
    let stop=start+2*Buffer.from(size,'hex').readUInt32LE()
    if(stop<=start||stop>text.length)err('闭包长度无效 [E510]')
    for(let i=start;i<stop;){
        if(text[i]!=='L'){i++;continue}
        if(i+14>stop)err('闭包常量越界 [E510]')
        const data=i+6,close=text.indexOf('L',data)
        if(close<0||!text.startsWith('L0000000',close)||(close-data)%2)err('闭包常量截断 [E510]')
        stop+=close-data
        if(stop>text.length)err('闭包长度越界 [E510]')
        i=close+8
    }
    return stop
}
function frameSlots(text,n){
    let top=Number(n),extra=0
    if(!Number.isSafeInteger(top)||top<0||top>4096)err('无效的帧参数数目 [E510]')
    const sizes=new Map([[47,3],[48,2],[49,2],[73,5],[78,5]])
    const codes=new Set([3,4,13,14,22,29,30,44,45,47,48,49,55,70,73,74,78,79,80,81])
    const markers=/IB|I1([A-Fa-f0-9]{8})I0@00000(\d\d)/g
    let m
    while((m=markers.exec(text))){
        if(m[0]==='IB'){
            markers.lastIndex=closureEnd(text,m.index)
            continue
        }
        const code=Number(m[2])
        if(!codes.has(code))continue
        if(code===81){
            const arg=text.slice(m.index-10,m.index)
            if(!/^I2[a-fA-F0-9]{8}$/.test(arg))err('列表下标槽缺失 [E510]')
            const index=Buffer.from(arg.slice(2),'hex').readUInt32LE()
            if(index>=8192)extra=Math.max(extra,index-8191)
            else top=Math.max(top,index+1)
        }
        const slot=Buffer.from(m[1],'hex').readUInt32LE()
        if(slot>=8192)extra=Math.max(extra,slot-8191)
        else top=Math.max(top,slot+(sizes.get(code)||1))
        if(top>4096||extra>512)err('局部值或分辨绑定槽超限 [E510]')
    }
    return BigInt(top+extra)
}
function marks(text){return Array.from(text.matchAll(/@(\d{7})/g),m=>BigInt(m[1]))}
function relocate(text,addresses,origin){
    return text.replace(/@(\d{7})/g,(_,s,index)=>{
        let id=Number(s),offset=0n
        if(id>=4000000&&id<5000000){id-=4000000;offset=5n}
        if(id>=9000000)id=23
        else if(id===8000021)id=21
        else if(id>=5000000)id-=5000000
        if(index%2||id>=addresses.length||addresses[id]<0n)err('重定位范围错误 '+s)
        const delta=addresses[id]+offset-origin-BigInt(index/2)-4n
        if(BigInt.asIntN(32,delta)!==delta)err('重定位超出有符号 32 位范围')
        return encode(delta,4n,true)
    })
}
function json(v){
    if(typeof v==='bigint')return v.toString()
    if(Array.isArray(v))return '['+v.map(json).join(',')+']'
    if(v instanceof Map)return '{'+keys(v).map(k=>json(k)+':'+json(v.get(k))).join(',')+'}'
    if(v&&typeof v==='object')return '{'+Object.keys(v).map(k=>json(k)+':'+json(v[k])).join(',')+'}'
    return JSON.stringify(v)
}
function integer(x){
    if(typeof x!=='string')return int(BigInt(x))
    if(!/^[+-]?\d+$/.test(x))err('整数格式有误 '+x)
    return int(BigInt(x))
}
function host(files,args,out){
    const pathOf=name=>path.resolve('C:/seed',name).replaceAll('\\','/')
    const entry=name=>files.get(pathOf(name))??err('未装入源文件 '+name)
    const type=name=>files.has(pathOf(name))?'文件':['C:/seed','C:/seed/本机'].includes(pathOf(name))?'目录':'不存在'
    const fn=Object.assign(Object.create(null),{
        参数:()=>args,诊断格式:()=>{},主动回收:()=>{},并行度:()=>1n,
        终止:(code,file,line,col,msg)=>err(file===undefined?code:msg===undefined?file+' ['+code+']':file+':'+line+':'+col+' '+msg+' ['+code+']'),输出:(...xs)=>console.log(...xs.map(String)),
        绝对路径:pathOf,合并路径:(a,b)=>pathOf(path.join(a,b)),文件种类:type,存在:name=>type(name)!=='不存在',
        路径文件:s=>s.slice(Math.max(s.lastIndexOf('/'),s.lastIndexOf('\\'))+1),
        路径目录:s=>s.slice(0,Math.max(s.lastIndexOf('/'),s.lastIndexOf('\\'))+1),
        读取:s=>data(entry(s)),试读原文:s=>attempt(()=>data(entry(s))),
        打开读流:s=>attempt(()=>entry(s)),流大小:b=>ok(len(b)),读块:(b,n)=>ok(b.subarray(0,Number(n))),
        写字节:(name,s)=>{
            if(pathOf(name)!==out||files.has(out))err('非预期或重复的引导产物 '+name)
            files.set(out,bytes(s))
        },
        码点:c=>BigInt(c.codePointAt(0)),字符:n=>String.fromCodePoint(Number(n)),
        词页:(词,址)=>({词:share(词),址:share(址)}),词元页:(text,id)=>attempt(()=>lexer.scan(text,id)),核词页:(text,id,file)=>lexer.scan(text,id),
        词元行:(s,p)=>attempt(()=>lexer.single(s,p)),闭合位:lexer.close,核括号:lexer.validate,
        命中词:(list,set)=>{const result=[];for(let i=0;i<list.length;i++)if(set.has(list[i]))result.push(BigInt(i));return result},
        词序:(s,t)=>BigInt(s.split(' ').indexOf(t)),
        字典:()=>new Map(),键集:keys,取值:(m,k,d)=>m.has(k)?m.get(k):d,查键:(m,k)=>at(m,k),已填:r=>r.ok,
        拼列:(a,b)=>a.concat(b),铺开:a=>a.flat(),子列:section,排序:a=>a.slice().sort(cmp),
        范围:(a,b)=>Array.from({length:Number(b-a)},(_,i)=>a+BigInt(i)),
        长度:len,字节长度:s=>BigInt(Buffer.byteLength(s)),截取:section,拼接:(arr,sep)=>arr.join(sep),
        开头:(s,t)=>s.startsWith(t),结尾:(s,t)=>s.endsWith(t),包含:(s,t)=>s.includes(t),
        分割:(s,t)=>s.split(t),替换:(s,a,b)=>s.split(a).join(b),分行:s=>s?s.replace(/\r?\n$/,'').split(/\r?\n/):[],
        小写:s=>s.toLowerCase(),大写:s=>s.toUpperCase(),去空白:s=>s.trim(),
        可展示:s=>!/[\u0000-\u001f\u007f-\u009f\u200b\ufeff]/u.test(s),
        文本:x=>typeof x==='boolean'?(x?'真':'假'):String(x),整数:integer,是整数:s=>attempt(()=>integer(s)).ok,
        // 自举源码只用到无小数部分的定点字面量。其他形式必须显式扩展这个子集。
        试整数:s=>attempt(()=>integer(s)),试定点:s=>attempt(()=>integer(s)),定点:integer,
        整除:(a,b)=>int(a/b),JSON:json,
        小端编码:(x,n)=>encode(x,n,true),大端编码:(x,n)=>encode(x,n,false),
        小端读取:(s,i,n)=>attempt(()=>readLE(s,i,n)),十六编码:s=>hex(Buffer.from(s)),
        SHA256:sum,字节摘要:s=>sum(bytes(s)),帧槽数:frameSlots,定位编号:marks,
        定位集合:(list,low)=>Array.from(new Set(list.flatMap(marks).filter(v=>v>=low))),定位字节:relocate
    })
    return new Proxy(fn,{get:(obj,k)=>Object.hasOwn(obj,k)?obj[k]:err('引导路径使用了未实现的调用 '+k)})
}
module.exports={host,helpers,sum}
