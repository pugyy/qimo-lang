// 单文件规则核对器。与契墨前端不共享解析、类型、判表分区或生成代码。
// 风险边界是静态声明。没有引入解析、用户函数调用或求值插件。
'use strict'
const {scan,validate}=require('../ddc/scan.cjs')
const MIN=-(1n<<63n), MAX=(1n<<63n)-1n
const nameRE=/^[\p{L}_〇][\p{L}\p{Nd}_〇]*$/u
const directions=['满','未满','超过','至多','>=','<','>','<=']
function requireThat(ok,text,code='E100'){
    if(!ok) throw Error(text+' ['+code+']')
}
function scaled(raw,precision) {
    const m=/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw)
    requireThat(m && raw.length<=128,'需要十进制数值','E114')
    const exp=Number(m[4]||0)-(m[3]||'').length+precision
    requireThat(Number.isInteger(exp)&&Math.abs(exp)<=128,'指数过长','E114')
    let v=BigInt(m[1]+m[2]+(m[3]||''))
    if(exp<0){
        const power=10n**BigInt(-exp)
        requireThat(v%power===0n,'无法按指定精度表示','E114')
        v/=power
    } else v*=10n**BigInt(exp)
    requireThat(v>=MIN && v<=MAX,'刻度超出整数范围','E114')
    return v
}
function display(axis,x) {
    if(axis.type==='文本')return '"'+x.replace(/[\u0000-\u001f"\\]/g,c=>c==='"'||c==='\\'?'\\'+c:'\\u'+c.codePointAt(0).toString(16).padStart(4,'0'))+'"'
    if(axis.items)return (axis.type==='布尔'?'':axis.type+'.')+axis.items[Number(x)]
    const p=axis.precision
    if(p<=0)return String(x)+axis.unit
    const digits=String(x<0n?-x:x).padStart(p+1,'0')
    return (x<0n?'-':'')+digits.slice(0,-p)+'.'+digits.slice(-p)+axis.unit
}
function snapshot(axis,x){
    if(axis.type==='文本')return JSON.stringify(x)
    const text=display(axis,x)
    return axis.precision>=0?'定点（'+text+'）':text
}
class Reader {
    constructor(text,context={}) {
        requireThat(!/\0|\r(?!\n)/u.test(text),'源码中有零字符或孤立回车')
        const page=scan(text)
        this.words=page.词
        this.locs=page.址
        this.i=0
        this.types=context.types||new Map([['整数',null],['布尔',['假','真']]])
        this.constants=context.constants||new Map()
        this.tables=new Map()
        requireThat(!validate(this.words).length,'括号不配对')
        this.skip()
    }
    get next(){return this.words[this.i]}
    at(){
        const packed=this.locs[this.i]||this.locs.at(-1)||0n
        return Number(packed>>24n)+':'+Number(packed&16777215n)
    }
    take(){
        requireThat(this.next!==undefined,'意外到达文件末尾')
        return this.words[this.i++]
    }
    eat(s){if(this.next!==s)return false;this.i++;return true}
    need(s){requireThat(this.eat(s),this.at()+' 应有 '+s)}
    skip(){while(this.eat(';')){}}
    end(){this.need(';');this.skip()}
    name(){
        const n=this.take()
        requireThat(nameRE.test(n),'需要名称')
        return n
    }
    literal(){
        const word=this.take()
        requireThat(word.startsWith('"'),'需要文本字面量')
        return word.slice(1)
    }
    axis(name,output=false){
        let type=this.name(),unit='',items=null,precision=-1
        if(type==='定点'){
            if(this.eat('[')){
                unit=this.name()
                requireThat(unit!=='整数'&&this.types.get(unit)===null,'单位未声明','E114')
                this.need(']')
                type+='['+unit+']'
            }
            this.need('精度')
            const n=this.take()
            requireThat(/^\d+$/.test(n)&&Number(n)<=18,'精度超出范围','E114')
            precision=Number(n)
        }else if(type!=='文本'||!output){
            requireThat(this.types.has(type),'列类型未声明 '+type,'E204')
            items=this.types.get(type)
            if(!items&&type!=='整数')unit=type
        }
        return {name,type,items,unit,precision,range:items?[0n,BigInt(items.length-1)]:[MIN,MAX]}
    }
    decimal(allowFraction) {
        const sign=this.eat('-')?'-':''
        let raw=this.take()
        if(allowFraction&&this.eat('.'))raw+='.'+this.take()
        requireThat(allowFraction||/^\d+$/.test(raw),'应为整数','E107')
        return sign+raw
    }
    value(a,cell=false){
        const c=this.constants.get(this.next)
        if(c&&!cell){
            this.take()
            requireThat(c.type===a.type,'常量类型不匹配','E107')
            return c.decimal===undefined?c.value:scaled(c.decimal,Math.max(a.precision,0))
        }
        if(a.type==='文本')return this.literal()
        if(a.items){
            if(a.type!=='布尔'&&this.next===a.type&&this.words[this.i+1]==='.'){this.i+=2}
            const i=a.items.indexOf(this.name())
            requireThat(i>=0,'不存在的成员','E204')
            return BigInt(i)
        }
        const fixed=a.precision>=0, wrap=fixed&&this.eat('定点')
        if(wrap)this.need('(')
        let raw=this.decimal(fixed)
        if(a.unit){
            if(!cell||this.next===a.unit)this.need(a.unit)
        } else if(fixed&&!/[eE]/.test(raw)&&this.eat('%'))raw+='e-2'
        if(wrap)this.need(')')
        return scaled(raw,Math.max(a.precision,0))
    }
    interval(a){
        if(this.eat('任意'))return a.range
        const op=a.items?-1:directions.indexOf(this.next)
        if(op>=0)this.take()
        let lo=this.value(a), hi=lo
        if(op<0&&this.eat('至')){
            requireThat(!a.items,'枚举不支持范围','E204')
            hi=this.value(a)
        }
        if(op>=0)switch(op%4){
            case 0:hi=MAX;break
            case 1:lo=MIN;hi--;break
            case 2:lo++;hi=MAX;break
            case 3:lo=MIN;break
        }
        requireThat(lo<=hi,'空范围','E203')
        return [lo,hi]
    }
    row(table,kind){
        const loc=this.at(),contract=kind==='约定'
        if(kind==='规则')this.need('当')
        const box=table.axes.map((a,j)=>{if(j)this.need(',');return this.interval(a)})
        if(contract)this.need(')')
        this.need(contract?'==':kind==='规则'?'则':'->')
        const value=this.value(table.result)
        let reason
        if(!contract||this.next==='因'){
            this.need(kind==='判表'?'据':'因')
            reason=this.literal()
            requireThat(reason.trim(),'理由为空')
        }
        if(contract||this.next!=='}')this.end()
        return {box,value,reason,loc}
    }
    trend(table){
        this.need('随')
        const name=this.name(),index=table.axes.findIndex(a=>a.name===name),op=this.take()
        requireThat(index>=0&&['不变','不增','不减','每步变化不超过'].includes(op),'趋势声明无效','E205')
        const ordered=a=>(!a.items&&a.type!=='文本')||a.type==='布尔'
        requireThat(op==='不变'||[table.axes[index],table.result].every(ordered),'列不可排序','E205')
        let limit=0n
        if(op==='每步变化不超过'){
            requireThat(!table.result.items&&table.result.type!=='文本','结果不是数值','E205')
            limit=this.value(table.result)
            requireThat(limit>=0n,'步长不能为负','E205')
        }
        this.skip()
        return {index,op,limit}
    }
    table(name,kind){
        this.need('(')
        const axes=[],rows=[],trends=[]
        do{
            const label=this.name()
            requireThat(!axes.some(x=>x.name===label),'重复列名')
            this.need(':')
            axes.push(this.axis(label))
        }while(this.eat(','))
        requireThat(axes.length<=64,'规则列数超限','E203')
        this.need(')');this.need('->')
        const result=this.axis('',true)
        const table={name,axes,result,rows,trends}
        this.skip()
        while(this.eat('保证')){
            const t=this.trend(table)
            requireThat(!trends.some(x=>x.index===t.index&&x.op===t.op),'趋势重复','E205')
            trends.push(t)
        }
        this.need('{');this.skip()
        while(!this.eat('}')){
            requireThat(rows.length<2048,'单表超过 2048 行','E203')
            rows.push(this.row(table,kind))
        }
        this.tables.set(name,table)
    }
    constant(){
        if(this.next.startsWith('"'))return {type:'文本',value:this.literal()}
        if(['真','假'].includes(this.next))return {type:'布尔',value:this.take()==='真'?1n:0n}
        if(this.types.get(this.next)){
            const type=this.name()
            this.need('.')
            const k=this.types.get(type).indexOf(this.name())
            requireThat(k>=0,'常量成员无效','E204')
            return {type,value:BigInt(k)}
        }
        const fixed=this.eat('定点')
        if(fixed)this.need('(')
        let decimal=this.decimal(fixed)
        let unit=''
        if(this.types.get(this.next)===null&&this.next!=='整数')unit=this.name()
        else if(fixed&&!/[eE]/.test(decimal)&&this.eat('%'))decimal+='e-2'
        if(fixed)this.need(')')
        else scaled(decimal,0)
        return {type:fixed?'定点'+(unit?'['+unit+']':''):unit||'整数',decimal}
    }
    declarations(){
        while(this.next!==undefined){
            const kind=this.take()
            requireThat(['单位','枚举','常量','规则','判表'].includes(kind),this.at()+' 核对器只处理独立的单位、枚举、字面常量和规则声明，请将规则单独存为一个模块')
            const name=this.name()
            requireThat(!['定点','文本'].includes(name)&&![this.types,this.tables,this.constants].some(m=>m.has(name)),'名称重复 '+name)
            if(kind==='单位')this.types.set(name,null)
            if(kind==='常量'){this.need('=');this.constants.set(name,this.constant())}
            if(kind==='枚举'){
                const names=[]
                this.need('{');this.skip()
                while(!this.eat('}')){
                    names.push(this.name())
                    if(this.next!=='}'&&!this.eat(','))this.need(';')
                    this.skip()
                }
                requireThat(names.length&&new Set(names).size===names.length,'枚举为空或有重名')
                this.types.set(name,names)
            }
            if(kind==='规则'||kind==='判表')this.table(name,kind)
            this.end()
        }
        return this.tables
    }
}
module.exports={Reader,display,snapshot,requireThat,MIN,MAX}
