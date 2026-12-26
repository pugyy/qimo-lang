// 只用于编译仓库内可信的编译器源码。读入声明及结构化语句，生成独立的 JS 引导阶段。
// 解析规则自行实现。只为目前的编译器子集提供运行时，所有未支持的执行路径直接报错。
'use strict'
const {scan}=require('./scan.cjs')
const op=new Map(['或','且','== !=','< <= > >=','|','^','&','<< >>','+ -','* / %'].flatMap((s,i)=>s.split(' ').map(t=>[t,i+1])))
const lit=JSON.stringify
const id=/^[\p{L}_〇][\p{L}\p{Nd}_〇]*$/u
class Parser {
    constructor(file,text){
        this.file=file
        const page=scan(text)
        this.t=page.词;this.locs=page.址;this.i=0
        this.next=0;this.scopes=[];this.loops=[]
        this.entry=[];this.defs=[]
    }
    where(){
        const loc=this.locs[this.i]||this.locs.at(-1)||0n
        return this.file+':'+(loc>>24n)+':'+(loc&16777215n)
    }
    fail(msg){
        throw Error(this.where()+' '+msg+'  '+this.t.slice(this.i,this.i+4).map(a=>a.slice(0,30)).join(' '))
    }
    peek(n=0){return this.t[this.i+n]}
    eat(s){if(this.peek()!==s)return false;this.i++;return true}
    take(s){
        if(s!==undefined&&this.peek()!==s)this.fail('期望 '+s)
        if(this.i>=this.t.length)this.fail('意外结束')
        return this.t[this.i++]
    }
    name(){
        if(!id.test(this.peek()||''))this.fail('期望名称')
        return this.take()
    }
    skip(){while(this.eat(';')){}}
    scope(){this.scopes.push(new Map())}
    drop(){this.scopes.pop()}
    fresh(){return '_v'+(++this.next)}
    bind(name,suffix=''){
        const key=this.fresh()
        const scope=this.scopes.at(-1)
        if(scope.has(name))this.fail('重复绑定 '+name)
        scope.set(name,key+suffix)
        return key
    }
    find(name){
        for(let i=this.scopes.length-1;i>=0;i--)if(this.scopes[i].has(name))return this.scopes[i].get(name)
        return null
    }
    type(){
        let name=this.name()
        if(this.eat('[')){name+='['+this.type()+']';this.take(']')}
        return name
    }
    declare(){
        const which=this.take(), name=this.name(), args=[], fields=[]
        this.scope()
        this.take('(')
        while(!this.eat(')')){
            const mut=this.eat('可变'), n=this.name()
            this.take(':');this.type()
            args.push(this.bind(n,mut?'.value':''))
            fields.push(n)
            if(this.peek()!==')')this.take(',')
        }
        let body
        if(which==='结构'){
            body='return {'+fields.map((f,k)=>lit(f)+':H.share('+args[k]+')').join(',')+'};'
        }else{
            if(this.eat('->'))this.type()
            this.skip()
            body=this.block()
        }
        this.drop()
        this.defs.push({name,code:'F['+lit(name)+']=function q_'+name+'('+args.join(',')+'){\n'+body+'\n};'})
    }
    items(close){
        const args=[]
        this.skip()
        while(!this.eat(close)){
            args.push(this.expr())
            this.skip()
            if(this.peek()!==close)this.take(',')
            this.skip()
        }
        return args
    }
    call(name){
        this.take('(')
        if(name==='改写'){
            const target=this.expr();this.take(',')
            const prop=this.name();this.take(',')
            const value=this.expr();this.take(')')
            return 'H.change('+target+','+lit(prop)+','+value+')'
        }
        if(name==='追加'||name==='记入'||name==='置'){
            const ident=this.name(), dst=this.find(ident)
            if(!dst)this.fail('需要已有集合 '+ident)
            this.take(',')
            return '('+dst+'=H.write('+[lit(name),dst,...this.items(')')].join(',')+'))'
        }
        const args=[],acquire=[],release=[]
        while(!this.eat(')')){
            if(this.eat('可变')){
                const id=this.name(),v=this.find(id)
                if(!v)this.fail('找不到写回目标 '+id)
                const t=this.fresh()
                acquire.push('const '+t+'={value:'+v+'};')
                args.push(t)
                release.push(v+'='+t+'.value;')
            }else if(name==='解码'&&args.length===1)args.push(lit(this.type()))
            else args.push(this.expr())
            if(this.peek()!==')')this.take(',')
        }
        const invoke='F['+lit(name)+']('+args.join(',')+')'
        if(acquire.length)return '(()=>{'+acquire.join('')+'const result='+invoke+';'+release.join('')+'return result})()'
        return invoke
    }
    atom(){
        let v
        const token=this.peek()
        if(this.eat('(')){v=this.expr();this.take(')')}
        else if(this.eat('['))v='H.list('+this.items(']').join(',')+')'
        else if(this.eat('非')||this.eat('!'))v='(!'+this.expr(11)+')'
        else if(this.eat('-'))v='H.int(-'+this.expr(11)+')'
        else if(this.eat('~'))v='(~'+this.expr(11)+')'
        else if(this.eat('真'))v='true'
        else if(this.eat('假'))v='false'
        else if(this.eat('空'))v='undefined'
        else if(token?.startsWith('"'))v=lit(this.take().slice(1))
        else if(/^[0-9]+$/.test(token))v=BigInt(this.take())+'n'
        else {
            const k=this.name()
            if(this.peek()==='(')v=this.call(k)
            else v=this.find(k)??'F['+lit(k)+']'
        }
        for(;;){
            if(this.eat('.'))v+='['+lit(this.name())+']'
            else if(this.eat('[')){v='H.at('+v+','+this.expr()+')';this.take(']')}
            else return v
        }
    }
    expr(low=1){
        let left=this.atom()
        while(op.get(this.peek())>=low){
            const sym=this.take(), right=this.expr(op.get(sym)+1)
            if(sym==='且'||sym==='或')left='('+left+(sym==='且'?'&&':'||')+right+')'
            else if(sym==='=='||sym==='!=')left=(sym==='!='?'!':'')+'H.eq('+left+','+right+')'
            else if(sym==='<<'||sym==='>>')left='H.shift('+left+','+right+','+(sym==='<<')+')'
            else if(sym==='/')this.fail('引导子集不允许隐含浮点运算')
            else{
                left='('+left+sym+right+')'
                if(['+','-','*'].includes(sym))left='H.int('+left+')'
            }
        }
        return left
    }
    block(){
        this.take('{')
        this.scope()
        const out=[]
        this.skip()
        while(!this.eat('}')){
            out.push(this.statement())
            this.skip()
        }
        this.drop()
        return out.join('\n')
    }
    condition(){
        const cond=this.expr()
        let s='if('+cond+'){\n'+this.block()+'\n}'
        this.skip()
        if(this.eat('否则'))s+='else '+(this.eat('若')?this.condition():'{\n'+this.block()+'\n}')
        return s
    }
    loop(kind){
        const label='L'+(++this.next)
        this.loops.push(label);this.scope()
        let head
        if(kind==='当')head='while('+this.expr()+')'
        else{
            const first=this.name()
            const second=this.eat(',')?this.name():null
            this.take('在')
            const seq=this.expr()
            const binding=second?'['+this.bind(first)+','+this.bind(second)+']':this.bind(first)
            head='for(const '+binding+' of H.each('+seq+','+!!second+'))'
        }
        const body=this.block()
        this.drop();this.loops.pop()
        return label+':'+head+'{\n'+body+'\n}'
    }
    statement(){
        const start=this.where(),k=this.peek()
        if(this.eat('若'))return this.condition()
        if(this.eat('当')||this.eat('遍历'))return this.loop(k)
        if(this.eat('继续')||this.eat('跳出')){
            const n=/^\d+$/.test(this.peek())?Number(this.take()):1
            if(n<1||n>this.loops.length)this.fail('跳转越界')
            return (k==='继续'?'continue ':'break ')+this.loops.at(-n)+';'
        }
        if(this.eat('返回'))return 'return '+this.expr()+';'
        if(this.eat('断言'))return 'H.assert('+this.expr()+','+lit(start)+');'
        if(this.eat('令')){
            this.eat('可变')
            const name=this.name()
            if(this.eat(':'))this.type()
            this.take('=')
            const val=this.expr()
            return 'let '+this.bind(name)+'=H.share('+val+');'
        }
        if(this.eat('接')){
            const name=this.name();this.take('=')
            const e=this.expr(), receipt=this.fresh()
            this.take('否则')
            this.scope()
            const cause=this.bind(this.name()), fail=this.block()
            this.drop()
            return 'const '+receipt+'='+e+';if(!'+receipt+'.ok){const '+cause+'='+receipt+'.error;'+fail+'}const '+this.bind(name)+'=H.share('+receipt+'.value);'
        }
        if(this.eat('使用')){
            const name=this.name();this.take('=')
            const value=this.expr()
            this.scope()
            const local=this.bind(name),body=this.block()
            this.drop()
            this.take('否则');this.scope()
            const error=this.bind(this.name()),fail=this.block()
            this.drop()
            return '{const result='+value+';if(result.ok){const '+local+'=result.value;\n'+body+'\n}else{const '+error+'=result.error;'+fail+'}}'
        }
        if(this.eat('分辨')){
            const e=this.expr(),opt=this.fresh()
            this.take('{');this.skip()
            this.take('有值');this.take('(');this.scope()
            const binding=this.bind(this.name())
            this.take(')');this.take('->')
            const yes=this.block()
            this.drop();this.skip()
            this.take('缺值');this.take('->')
            const no=this.block()
            this.skip();this.take('}')
            return '{const '+opt+'='+e+';if('+opt+'.ok){const '+binding+'='+opt+'.value;'+yes+'}else{'+no+'}}'
        }
        if(this.peek(1)==='.'){
            const name=this.name(),v=this.find(name)
            if(!v)this.fail('字段写入目标未定义 '+name)
            this.take('.')
            const key=lit(this.name())
            let ix
            if(this.eat('[')){ix=this.expr();this.take(']')}
            this.take('=')
            let value=this.expr()
            if(ix)value='H.write("记入",H.share('+v+'['+key+']),'+ix+','+value+')'
            return v+'=H.change('+v+','+key+','+value+');'
        }
        if(this.peek(1)==='='||this.peek(1)==='['){
            const name=this.name(), v=this.find(name)
            if(!v)this.fail('写入未绑定的名称 '+name)
            if(this.eat('[')){
                const ix=this.expr();this.take(']');this.take('=')
                return v+'=H.write("置",'+v+','+ix+','+this.expr()+');'
            }
            this.take('=')
            return v+'=H.share('+this.expr()+');'
        }
        if(this.peek(1)!=='(')this.fail('未支持的语句')
        return this.expr()+';'
    }
    translate(importFile){
        this.scope()
        this.skip()
        while(this.i<this.t.length){
            if(this.eat('引入')){
                const file=this.take()
                if(!file.startsWith('"'))this.fail('需要字面量引入')
                importFile(file.slice(1))
            }else if(this.eat('铭牌')){
                while(!this.eat(';'))this.take()
            }else if(['函数','操作','结构'].includes(this.peek()))this.declare()
            else this.entry.push(this.statement())
            this.skip()
        }
        this.drop()
        return this
    }
}
function lower(read){
    const seen=new Set(), defs=new Map(), top=[]
    function visit(name){
        if(seen.has(name))return
        seen.add(name)
        const p=new Parser(name,read(name)).translate(visit)
        for(const d of p.defs){
            if(defs.has(d.name))throw Error('重名 '+d.name)
            defs.set(d.name,d.code)
        }
        if(name!=='编译器.qm'&&p.entry.length)throw Error('引导模块中不应有自由语句 '+name)
        top.push(...p.entry)
    }
    visit('编译器.qm')
    return {source:'"use strict";\n'+Array.from(defs.values()).join('\n')+'\n'+top.join('\n')+'\n',files:seen.size,definitions:defs.size}
}
module.exports={lower,Parser}
