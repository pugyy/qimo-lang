// 固定种子构造两种表语法，按不同次序切分四个维度，再打乱行。
// 独立读回生成的源码求值。每种返回类型都检查结果和依据，按组合位置逐个比较。
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {spawnSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const {parse}=require('./核验.cjs')
const {MIN,MAX}=require('./读表.cjs')
const sha=x=>createHash('sha256').update(x).digest('hex')
function money(x){
    const s=String(x<0n?-x:x).padStart(3,'0')
    return (x<0n?'-':'')+s.slice(0,-2)+'.'+s.slice(-2)+'元'
}
function generate(seed){
    let state=seed
    const pick=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return Math.floor(state*n/4294967296)}
    const shuffle=xs=>{
        for(let i=xs.length-1;i>0;i--){
            const j=pick(i+1)
            const temp=xs[j];xs[j]=xs[i];xs[i]=temp
        }
        return xs
    }
    const groups=['学生','教师','访客'],enabled=['假','真']
    function coordinates(){
        const set=new Set([MIN,MIN+1n,MAX-1n,MAX,-1n,0n,1n,-101n,-100n,99n,100n,101n])
        while(set.size<31){
            const center=BigInt(pick(200001)-100000)
            for(const n of [center-1n,center,center+1n])if(set.size<31)set.add(n)
        }
        return [...set].sort((a,b)=>a<b?-1:a>b?1:0)
    }
    const axes=[[0n,1n,2n],coordinates(),coordinates(),[0n,1n]]
    const types=['整数','元','定点[元] 精度 2','布尔','读者','文本']
    const quantity=(k,x)=>k===1?x+'件':money(x)
    function interval(k,[a,b]){
        if(a===0&&b===axes[k].length-1)return '任意'
        if(k===0)return groups[a]
        if(k===3)return enabled[a]
        const x=axes[k][a],y=b===30?MAX:axes[k][b+1]-1n
        const lo=quantity(k,x),hi=quantity(k,y)
        if(x===y)return lo
        if(b===30)return pick(2)?'满 '+lo:'≥ '+lo
        if(a===0)return pick(2)?'至多 '+hi:'未满 '+quantity(k,y+1n)
        return lo+' 至 '+hi
    }
    function result(type,i){
        const n=BigInt(pick(19993)-9996)
        return [String(n),n+'元',money(n),enabled[pick(2)],groups[pick(3)],'“项'+i+'”'][type]
    }
    let source='单位 件\n单位 元\n枚举 读者 { 学生，教师，访客 }\n'
    const names=[]
    for(let t=0;t<18;t++){
        const table='案'+t,kind=t%2?'规则':'判表',type=t%types.length
        names.push(table)
        const rows=[]
        const split=(box,available)=>{
            if(!available.length||available.length===1&&pick(3)===0){
                const prefix=kind==='规则'?'当 ':'',then=kind==='规则'?' 则 ':' → ',why=kind==='规则'?' 因 ':' 据 '
                rows.push(prefix+box.map((b,k)=>interval(k,b)).join('，')+then+result(type,rows.length)+why+'“r'+rows.length+'”')
                return
            }
            const k=available[pick(available.length)],rest=available.filter(i=>i!==k)
            const cut=1+pick(30)
            const pieces=k===0||k===3?axes[k].map((_,i)=>[i,i]):[[0,cut-1],[cut,30]]
            for(const p of pieces){
                const next=box.slice()
                next[k]=p
                split(next,rest)
            }
        }
        split(axes.map(a=>[0,a.length-1]),[0,1,2,3])
        source+=kind+' '+table+'（身份：读者，数量值：件，书款：定点[元] 精度 2，加急：布尔） → '+types[type]+' {\n    '+shuffle(rows).join('\n    ')+'\n}\n'
    }
    const decl=parse(source)
    const expected=[]
    const output=(a,n)=>{
        if(a.items)return a.items[Number(n)]
        if(a.type==='文本')return n
        if(a.precision>=0)return money(n).replace(/(\.\d)0元$/,'$1元').replace(/\.0元$/,'元')
        return String(n)+a.unit
    }
    for(const t of decl.tables.values()){
        for(const a of axes[0])for(const b of axes[1])for(const c of axes[2])for(const d of axes[3]){
            const pos=[a,b,c,d]
            const row=t.rows.find(r=>pos.every((x,i)=>r.box[i][0]<=x&&r.box[i][1]>=x))
            assert.ok(row)
            expected.push(output(t.result,row.value)+'/'+row.reason)
        }
    }
    const main=[
        '令 各人 = ['+groups.map(x=>'读者.'+x).join('，')+']',
        '令 各数 = ['+axes[1].map(x=>quantity(1,x)).join('，')+']',
        '令 各款 = ['+axes[2].map(x=>'定点（'+money(x)+'）').join('，')+']'
    ]
    for(const name of names){
        const call=name+'（人，数，款，急）'
        main.push('遍历 人 在 各人 {','    遍历 数 在 各数 {','        令 可变 日志：列表[文本] = []','        遍历 款 在 各款 {','            遍历 急 在 [假，真] {',
            '                追加（日志，文本（'+call+'） + “/” + 依据（'+call+'））','            }','        }','        输出（拼接（日志，“，”））','    }','}')
    }
    return {program:'权限（终端）\n'+source+main.join('\n')+'\n',expected,axes,tables:names.length}
}
module.exports=function({file,material,run,portable},seed=20261227){
    const {program,expected,axes,tables}=generate(seed)
    const source=material('交叉规则.qm',program)
    const target=({'darwin-arm64':'macos-arm64','linux-x64':'linux-x64','linux-arm64':'linux-arm64','win32-x64':'windows-x64'})[process.platform+'-'+process.arch]
    const compare=(name,text)=>{
        const actual=text.trim().split(/，|\r?\n/u)
        assert.equal(actual.length,expected.length,name+' 规则返回值数量')
        for(let i=0;i<actual.length;i++){
            if(actual[i]===expected[i])continue
            let j=i
            const pos=axes.slice().reverse().map(a=>{const x=a[j%a.length];j=Math.floor(j/a.length);return x}).reverse()
            assert.fail(name+' 案'+j+' 刻度 '+pos.join(',')+' 期望 '+expected[i]+'，得到 '+actual[i])
        }
    }
    compare(process.platform==='win32'&&!portable?target:'WASI',run(['运行',source]))
    if(portable&&target&&process.platform!=='win32'){
        const exe=file('cross-rules')
        run(['原编',source,exe,'--目标',target])
        const r=spawnSync(exe,[],{timeout:90000,maxBuffer:16<<20,encoding:'utf8'})
        if(r.error)throw r.error
        assert.ok(!r.signal&&r.status===0&&!r.stderr,String(r.stderr).slice(0,300))
        compare(target,r.stdout)
    }
    console.log('通过  独立规则求值',tables,'张随机表',expected.length,'个输入的返回值和理由')
    return {seed,tables,count:expected.length,sourceSHA256:sha(program),resultSHA256:sha(expected.join('\n')+'\n')}
}
