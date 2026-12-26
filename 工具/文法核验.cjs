// 从公开 EBNF 构造独立的词流识别器。按备选项顺序尝试，禁止空循环和左递归。
// 测试只判语法，可见性、类型、资源、能力与契约由语义验收另行覆盖。
'use strict'
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const file=process.argv[2]||'docs/契墨.ebnf'
const grammar=fs.readFileSync(file,'utf8').replace(/\(\*[\s\S]*?\*\)/gu,'')
const words=grammar.match(/"[^"\r\n]*"|\?[^?\r\n]+\?|[\p{L}\p{N}_]+|[^\s]/gu)
const rules=new Map(), lexNames=new Set()
let index=0
function eat(w){if(words[index]!==w)return false;index++;return true}
function need(w){assert.ok(eat(w),'文法中缺少 '+w+' 附近 '+words.slice(index-3,index+5).join(' '))}
function expression(){
    const alts=[]
    do{
        const pieces=[]
        while(index<words.length&&![';',']','}',')','|'].includes(words[index])){
            const x=words[index++]
            if(['(','[','{'].includes(x)){
                const sub=expression()
                need({'(':')','[':']','{':'}'}[x])
                pieces.push(x==='('?sub:[x,sub])
            }else if(x.startsWith('"'))pieces.push(['token',x.slice(1,-1)])
            else if(x.startsWith('?')){lexNames.add(x);pieces.push(['lex',x])}
            else pieces.push(['ref',x])
        }
        assert.ok(pieces.length,'空备选')
        alts.push(pieces.length===1?pieces[0]:['seq',pieces])
    }while(eat('|'))
    return alts.length===1?alts[0]:['alt',alts]
}
while(index<words.length){
    const key=words[index++]
    assert.ok(!rules.has(key),'重复定义 '+key)
    need('=')
    rules.set(key,expression())
    need(';')
}
const reachable=new Set()
function visit([k,v]){
    if(k==='ref'){
        assert.ok(rules.has(v),'未定义 '+v)
        if(!reachable.has(v)){reachable.add(v);visit(rules.get(v))}
    }else if(k==='['||k==='{')visit(v)
    else if(k==='seq'||k==='alt')v.forEach(visit)
}
for(const entry of ['程序','约定文件'])visit(['ref',entry])
assert.deepEqual([...rules.keys()].filter(x=>!reachable.has(x)),[],'不可达产生式')
const reserved=new Set('末尾 令 常量 可变 结构 联合 单位 函数 操作 私有 枚举 流程 分辨 若 否则 返回 当 继续 跳出 接 任务组 使用 事务 发起 真 假 空 保证 要求 断言 结果 非 且 或 遍历 在 权限 测试 测试权限 判表'.split(' '))
const aliases={'【':'[','】':']','。':'.','·':'*','×':'*','÷':'/','−':'-','→':'->','≤':'<=','≥':'>=','≠':'!='}
function scan(source){
    const a=[]
    const ident=/[\p{L}_〇][\p{L}\p{Nd}_〇]*/uy
    const num=/[0-9]+(?:(?:\.[0-9]+)?[Ee][+-]?[0-9]+)?/y
    const atom=c=>aliases[c]||c
    const endQuote={'“':'”','‘':'’',"'":"'","\"":"\""}
    let line=0
    for(const original of source.replace(/^\uFEFF/,'').split('\n')){
        line++
        const s=original.replace(/[！-／０-９：-＠［-｀｛-～]/gu,c=>String.fromCharCode(c.charCodeAt(0)-65248))
        let i=0
        while(i<s.length){
            const c=original[i]
            if(c==='#'||c==='＃'||original.startsWith('//',i))break
            if(' \t\r　'.includes(c)){i++;continue}
            const start=i
            let v,what='literal'
            const end=endQuote[c]
            if(end){
                i++
                while(i<s.length&&original[i]!==end){
                    if(original[i]==='\\'){
                        i++
                        assert.ok(i<s.length&&'nrt\\"\'”’'.includes(original[i]),'转义错误')
                    }
                    i++
                }
                assert.ok(i<s.length,'未闭合字符串')
                i++;v='〈字串〉';what='string'
            }else{
                ident.lastIndex=num.lastIndex=i
                if(num.test(s)){
                    i=num.lastIndex;v=s.slice(start,i);what=/e/i.test(v)?'exp':'int'
                }else if(ident.test(s)){
                    i=ident.lastIndex;v=original.slice(start,i);what='name'
                    assert.notEqual(v,'末尾')
                }else{
                    v=atom(s[i++])
                    const pair=v+atom(s[i]||'')
                    if(['->','!=','==','<=','>=','<<','>>','|>'].includes(pair)){
                        v=pair==='|>'?'▷':pair;i++
                    }
                }
            }
            a.push({v,what,line,col:start+1})
        }
        a.push({v:';',line,col:i+1})
    }
    return a
}
const units=new Set()
const lexical={
    '?标识?':(a,i)=>a[i].what==='name'&&!reserved.has(a[i].v),
    '?十进整数?':(a,i)=>a[i].what==='int',
    '?带指数十进数?':(a,i)=>a[i].what==='exp',
    '?带引号文本?':(a,i)=>a[i].what==='string',
    '?声明单位或万亿缩写?':(a,i)=>units.has(a[i].v)||/^[万亿][元人件次米吨份个]$/.test(a[i].v)&&units.has(a[i].v[1]),
    '?后缀百分号?':(a,i)=>a[i].v==='%'&&([',',')',']','}',';','*','/','==','!=','>','>=','<','<='].includes(a[i+1]?.v)
        ||(a[i-1]?.what==='exp'||a[i-2]?.v==='.')&&['+','-'].includes(a[i+1]?.v)),
    '?年月日组合?':(a,i)=>/^[0-9]{4}$/.test(a[i].v)&&/^年[0-9]{1,2}月[0-9]{1,2}日$/.test(a[i+1]?.v)?2:0
}
assert.deepEqual([...lexNames].sort(),Object.keys(lexical).sort())
function check(a,entry,label){
    let far=0,wanted=new Set()
    const cache=new Map()
    function match([k,v],i){
        if(k==='token'||k==='lex'){
            const n=i<a.length&&(k==='token'?a[i].v===v:lexical[v](a,i))
            if(n)return i+Number(n)
            if(i>far){far=i;wanted.clear()}
            if(i===far)wanted.add(v)
            return -1
        }
        if(k==='ref'){
            let store=cache.get(v)
            if(!store){store=new Map();cache.set(v,store)}
            const before=store.get(i)
            if(before!==undefined){
                if(before===-2)throw Error('左递归 '+v)
                return before
            }
            store.set(i,-2)
            const j=match(rules.get(v),i)
            store.set(i,j)
            return j
        }
        if(k==='seq'){
            for(const sub of v){i=match(sub,i);if(i<0)break}
            return i
        }
        if(k==='alt'){
            for(const sub of v){const to=match(sub,i);if(to>=0)return to}
            return -1
        }
        if(k==='['){const j=match(v,i);return j<0?i:j}
        if(k==='{'){
            for(;;){
                const to=match(v,i)
                if(to<0)return i
                if(to===i)throw Error('重复项未消耗输入')
                i=to
            }
        }
        throw Error('未知产生式')
    }
    const n=match(['ref',entry],0)
    if(n===a.length)return ''
    const hit=a[far]||a.at(-1)
    return label+':'+hit.line+':'+hit.col+' '+a.slice(Math.max(0,far-4),far+4).map(x=>x.v).join(' ')+' 期望 '+[...wanted].slice(0,9).join(' ')
}
function files(dir){
    return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
        .flatMap(f=>f.isDirectory()&&f.name!=='本机'?files(path.join(dir,f.name)):f.isFile()&&/\.qmc?$/.test(f.name)?[path.join(dir,f.name)]:[])
}
const corpus=['docs','示例','扩展','工具','内核'].flatMap(files)
const scans=corpus.map(p=>{
    const a=scan(fs.readFileSync(p,'utf8'))
    for(let i=1;i<a.length;i++)if(a[i-1].v==='单位'&&a[i].what==='name')units.add(a[i].v)
    return [p,a]
})
const failures=[]
for(const [name,a] of scans){
    const error=check(a,name.endsWith('.qmc')?'约定文件':'程序',name)
    if(error)failures.push(error)
}
if(failures.length)throw Error(failures.length+' 处无法识别\n'+failures.slice(0,18).join('\n'))
const invalid=['令 名 =','令 数 = [1 2]','函数 例（值 整数） {}','函数 例（可变 值：整数） {}','若 真 { 输出（1）','任务组 { }','返回 （1，2）','使用 流 {}','令 x = 1 令 y = 2','判表 表（数：整数） → 整数 { 任意 → 0 }']
for(const s of invalid)assert.ok(check(scan(s),'程序',s),s+' 不应通过')
assert.ok(check(scan('约定 价格（任意）'),'约定文件','约定'))
console.log('通过  EBNF',rules.size,'条，实际源码和约定',corpus.length,'份，语法反例',invalid.length+1,'份')
