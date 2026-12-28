// 从受信编译器源码取得生产选指器，用一个仅接收块编号的小宿主逐步核对跳转。
// 不接受外部源代码或二进制输入。每个可执行块先调用一次宿主，无限环按步数停止。
'use strict'
const path=require('node:path')
const assert=require('node:assert/strict')
const {readSources}=require('./ddc/build.cjs')
const {lower}=require('./ddc/lower.cjs')
const {host,helpers}=require('./ddc/host.cjs')
const files=readSources(path.join(__dirname,'..','内核'))
const {source}=lower(name=>{
    if(name==='编译器.qm')return '引入 “核心.qm”\n引入 “网编.qm”\n引入 “网格.qm”\n引入 “刻印.qm”'
    if(name==='基座.qm'||name==='网基.qm')return ''
    return files.get('C:/seed/'+name).toString('utf8')
})
const F=host(files,[],'')
new Function('F','H',source)(F,helpers)
const num=n=>F.网长(BigInt(n))
const seg=(n,hex)=>F.网段(BigInt(n),hex)
const i64=n=>F.网数(BigInt(n))
function make(code,data) {
    // (import "m" "s" (func (param i64) (result i64))) (func (export "f") (result i64))
    const binary='0061736D01000000'+seg(1,'0260017E017E6000017E')+seg(2,'01016D01730000')+
        seg(3,'0101')+seg(5,'010001')+seg(7,'0101660001')+seg(10,'01'+code)+
        (data?seg(11,'01004180080B'+num(data.length/2)+data):'')
    return new WebAssembly.Module(Buffer.from(binary,'hex'))
}
let natural=0,general=0,steps=0
const limit=384
// -1 返回，null 自然下行，整数为无条件跳，单元素数组为条件跳，多元素为分辨。
function check(graph,kind) {
    const parts=[],labels=[]
    const add=(i,s='',t=-1,ts=[])=>parts.push(F.网片(BigInt(i),s,BigInt(t),ts.map(BigInt)))
    for(const [i,j] of graph.entries()){
        add(i,i64(i)+'10002100')
        if(j===null)continue
        if(j===-1)add(i,'42000F')
        else if(typeof j==='number'){add(i,'0C',j);labels.push(j)}
        else if(j.length===1){add(i,'2000500D',j[0]);labels.push(...j)}
        else{add(i,'',-1,j);labels.push(...j)}
    }
    const n=BigInt(graph.length)
    const short=F.网顺段(parts,n)
    if(kind!==undefined)assert.equal(Boolean(short),kind)
    const store={value:F.网空仓(1024n)}
    const code=F.网布块(parts,labels.map(BigInt),n,store)
    if(short&&labels.length){assert.equal(code,short);natural++}
    if(!short)general++
    const mod=make(code,F.网常量(store.value))
    for(const seed of [0,1,2,7]){
        const expected=[],actual=[]
        function choice(i,step){
            const shape=graph[i]
            return (Math.imul(i+7,65537)+step*5+seed)%(Array.isArray(shape)&&shape.length>1?shape.length:2)
        }
        for(let i=0;i>=0&&i<graph.length&&expected.length<limit;){
            expected.push(i)
            const x=choice(i,expected.length),b=graph[i]
            i=b===null?i+1:typeof b==='number'?b:b.length===1?(x?i+1:b[0]):b[x]
        }
        const stop=new Error('已到步数上限')
        const inst=new WebAssembly.Instance(mod,{m:{s(id){
            if(actual.length===limit)throw stop
            actual.push(Number(id))
            return BigInt(choice(Number(id),actual.length))
        }}})
        try{assert.equal(inst.exports.f(),0n)}catch(e){if(e!==stop)throw e}
        assert.deepEqual(actual,expected,JSON.stringify(graph))
        steps+=expected.length
    }
}
check([[3],null,0,-1],true)
check([[2],null,[1],null,0,-1],false)
check([[3,1,0],[2],1,[4,0],-1],true)
check([[4],[3],[1],0,-1],true)
check([[3],null,0,[1],-1],false)
check([0],true)
check([null,-1],true)
check(Array.from({length:164},(_,i)=>i===163?-1:[i+1]),true)
check([Array.from({length:144},(_,i)=>i+1),...Array(144).fill(-1)],true)
let state=0x51a27abc
const pick=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state>>>6)%n}
for(let t=0;t<512;t++){
    const n=3+pick(29),graph=[]
    for(let i=0;i<n-1;i++){
        const target=()=>t%3===0?i+1+pick(n-i-1):pick(n)
        graph.push([null,target(),[target()],[target(),target(),target()],null,[target()]][pick(6)])
    }
    check([...graph,-1])
}
// 对穿过空跳块的所有目标独立追踪。环内的任意归约点都必须保持循环。
for(let t=0;t<256;t++){
    const graph=Array.from({length:1+pick(96)},()=>pick(3)===0?-1:0)
    for(let i=0;i<graph.length;i++)if(graph[i]===0)graph[i]=pick(graph.length)
    const ir={流:{指令:graph.map(v=>({号:v<0?9n:4n}))},块:graph.map((v,i)=>({首:BigInt(i),尾:BigInt(i+1),后:[BigInt(v)]}))}
    const map=F.直跳目标(ir).map(Number)
    for(let i=0;i<map.length;i++){
        let k=i
        const seen=new Set()
        while(graph[k]>=0&&!seen.has(k)){seen.add(k);k=graph[k]}
        if(graph[k]<0)assert.equal(map[i],k)
        else{
            const cycle=new Set()
            while(!cycle.has(k)){cycle.add(k);k=graph[k]}
            assert.ok(cycle.has(map[i]))
            assert.equal(map[map[i]],map[i])
        }
    }
}
assert.ok(natural>100&&general>100&&steps>10000)
console.log('通过  WebAssembly 结构分支',natural,'通用调度',general,'动态轨迹',steps,'步，空跳图 256 份')
