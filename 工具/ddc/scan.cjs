// 独立实现引导子集所需的扫描器，同时为前端源码提供词页。位置按码点计。
'use strict'
const signs=new Map(Object.entries({'【':'[','】':']','。':'.','·':'*','×':'*','÷':'/','−':'-','→':'->','≤':'<=','≥':'>=','≠':'!=','▷':'▷'}))
const quotes=new Map([['"','"'],["'","'"],['“','”'],['‘','’']])
const escape=new Map([['n','\n'],['r','\r'],['t','\t'],['\\','\\'],['"','"'],["'","'"],['”','”'],['’','’']])
const pairs=new Set(['->','!=','<=','==','>=','<<','>>','|>'])
const flat=x=>x>='！'&&x<='～'?String.fromCharCode(x.charCodeAt(0)-65248):x
function sign(x) {
    const f=flat(x)
    return f&&'()[]{}.,:;+-*/%=<>!&|^~'.includes(f)?f:signs.get(x)
}
function line(raw,out,loc) {
    const chars=/[\uD800-\uDFFF]/.test(raw)?Array.from(raw):raw
    let p=0
    function push(token,col){out.词.push(token);out.址.push(loc(col+1))}
    const digit=pos=>{const ch=flat(chars[pos]);return ch>='0'&&ch<='9'}
    while(p<chars.length){
        const i=p,ch=chars[p++]
        if(ch==='#'||ch==='＃'||ch==='/'&&chars[p]==='/')break
        if(' \t\r　'.includes(ch))continue
        if(quotes.has(ch)){
            const end=quotes.get(ch)
            let a=p,token='"'
            while(p<chars.length&&chars[p]!==end){
                if(chars[p]==='\\'){
                    token+=rawSlice(a,p)
                    const c=chars[++p]
                    if(!escape.has(c))throw Error('未知转义 '+c)
                    token+=escape.get(c);a=p+1
                }
                p++
            }
            if(p===chars.length)throw Error('未闭合的字面量')
            token+=rawSlice(a,p++)
            push(token,i)
        }else if(digit(i)){
            while(digit(p))++p
            // 普通定点字面量的点与小数部分由前端合并。科学记数法作为一个词。
            let q=p
            if(flat(chars[q])==='.'&&digit(q+1)){
                q++
                while(digit(q))++q
            }
            if(flat(chars[q])==='e'||flat(chars[q])==='E'){
                ++q
                if(flat(chars[q])==='+'||flat(chars[q])==='-')++q
                if(digit(q)){while(digit(q))++q;p=q}
            }
            push(rawSlice(i,p).replace(/[！-～]/g,flat),i)
        }else{
            const op=sign(ch)
            if(op){
                const s=op+sign(chars[p])
                if(pairs.has(s)){push(s==='|>'?'▷':s,i);++p}
                else push(op,i)
            }else{
                if(!/^[\p{L}_〇]$/u.test(ch))throw Error('引导子集不识别字符 '+JSON.stringify(ch))
                while(p<chars.length&&/^[\p{L}\p{Nd}_〇]$/u.test(chars[p]))p++
                const name=rawSlice(i,p)
                if(name==='末尾'||p-i>1024)throw Error('无效的内核名称')
                push(name,i)
            }
        }
    }
    // 注释的分号位于起始注释符的后一列。
    push(';',p)
    function rawSlice(a,b){return typeof chars==='string'?chars.slice(a,b):chars.slice(a,b).join('')}
}
function scan(text,id=0n){
    const out={词:[],址:[]}
    const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/)
    if(lines.at(-1)==='')lines.pop()
    for(let i=0;i<lines.length;i++){
        const base=(id<<48n)|(BigInt(i+1)<<24n)
        try{line(lines[i],out,c=>base+BigInt(c))}
        catch(e){throw Error((i+1)+' '+e.message)}
    }
    return out
}
function single(text,prefix){
    const out={词:[],址:[]}
    line(text,out,c=>prefix?prefix+':'+c:String(c))
    for(let i=0;i<3;i++){out.词.push('末尾');out.址.push(prefix)}
    return [out.词,out.址]
}
const opens={'(':')','[':']','{':'}'}
function validate(tokens){
    const stack=[]
    for(let i=0;i<tokens.length;i++){
        const c=tokens[i]
        if(Object.hasOwn(opens,c)){
            if(stack.length>=192)return [BigInt(i),1n]
            stack.push(i)
        }else if(c===')'||c===']'||c==='}'){
            if(!stack.length||opens[tokens[stack.pop()]]!==c)return [BigInt(i),2n]
        }
    }
    return stack.length?[BigInt(stack.at(-1)),3n]:[]
}
function close(tokens,k){
    const i=Number(k),start=tokens[i],end=opens[start]
    if(!end)return -1n
    let depth=1
    for(let j=i+1;j<tokens.length;j++){
        if(tokens[j]===start)++depth
        else if(tokens[j]===end&&!--depth)return BigInt(j)
    }
    return -1n
}
module.exports={scan,single,validate,close}
