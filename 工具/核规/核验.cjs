// 规则声明的独立参考实现。契墨使用多轴扫描和交区切除。
// 本实现用 BigInt 计数验证全集覆盖，用交集的基数验证限改的两个包含方向。
'use strict'
const {Reader,display,snapshot,requireThat,MIN,MAX}=require('./读表.cjs')
const max=(x,y)=>x>y?x:y
const min=(x,y)=>x<y?x:y
const volume=box=>box.reduce((n,[l,h])=>n*(h-l+1n),1n)
const domain=t=>volume(t.axes.map(a=>a.range))
const equal=(a,b)=>a.value===b.value&&a.reason===b.reason
function meet(a,b){
    const result=[]
    for(let i=0;i<a.length;i++){
        const lo=max(a[i][0],b[i][0]), hi=min(a[i][1],b[i][1])
        if(lo>hi)return null
        result.push([lo,hi])
    }
    return result
}
function overlaps(a,b,skip=-1){
    for(let j=0;j<a.length;j++)if(j!==skip&&(a[j][0]>b[j][1]||b[j][0]>a[j][1]))return false
    return true
}
function limit(){
    let left=24000000
    return n=>{left-=n;requireThat(left>=0,'独立核规比较预算已用完，请拆分表','E203')}
}
function disjoint(rows,budget,kind){
    let total=0n
    for(let i=0;i<rows.length;i++){
        const row=rows[i]
        total+=volume(row.box)
        budget(i*row.box.length)
        for(let j=0;j<i;j++)if(overlaps(rows[j].box,row.box)){
            requireThat(false,kind+'第 '+(j+1)+' 行和第 '+(i+1)+' 行同时命中',kind==='限改'?'E206':'E202')
        }
    }
    return total
}
function trend(t,{index,op,limit},budget){
    budget(t.rows.length**2*t.axes.length)
    for(const a of t.rows)for(const b of t.rows){
        if(a===b||a.box[index][1]+1n!==b.box[index][0]||!overlaps(a.box,b.box,index))continue
        const x=a.value,y=b.value
        const ok=op==='不变'?x===y:op==='不增'?y<=x:op==='不减'?y>=x:max(x-y,y-x)<=limit
        requireThat(ok,t.name+' 在 '+a.loc+' 与 '+b.loc+' 之间不符合 '+op,'E205')
    }
}
function parse(text,budget=limit()){
    const r=new Reader(text)
    const tables=r.declarations()
    requireThat(tables.size>0,'缺少规则表','E201')
    for(const t of tables.values()){
        const actual=disjoint(t.rows,budget,'规则')
        requireThat(domain(t)===actual,t.name+' 未覆盖 '+String(domain(t)-actual)+' 种输入','E201')
        for(const condition of t.trends)trend(t,condition,budget)
    }
    return r
}
function check(table,inputs){
    requireThat(inputs.length===table.axes.length,'参数数量不符','E107')
    const pos=inputs.map((text,i)=>{
        requireThat(typeof text==='string'&&!/[;；#＃\r\n]|\/\//u.test(text),'请给出单个常量','E107')
        const p=new Reader(text.trim())
        const value=p.value(table.axes[i],true)
        p.end()
        requireThat(p.next===undefined,'列值后出现多余内容','E107')
        return value
    })
    const i=table.rows.findIndex(r=>pos.every((x,j)=>r.box[j][0]<=x&&x<=r.box[j][1]))
    requireThat(i>=0,'输入没有匹配行','E201')
    const row=table.rows[i]
    return {row:i+1,result:display(table.result,row.value),reason:row.reason,at:row.loc}
}
function approval(text,project,budget,only=''){
    const p=new Reader(text,project),byName=new Map()
    let count=0
    while(p.next!==undefined){
        p.need('约定')
        const name=p.name(),t=project.tables.get(name)
        requireThat(t&&(!only||name===only),'约定指定了错误的表','E206')
        requireThat(++count<=(only?256:1000),'约定条数超限','E203')
        if(!only&&p.next==='随'){
            trend(t,p.trend(t),budget)
            continue
        }
        p.need('(')
        const row=p.row(t,'约定')
        if(!byName.has(name))byName.set(name,[])
        byName.get(name).push(row)
    }
    requireThat(count,'约定不能为空',only?'E206':'E306')
    return byName
}
// 严约允许重复覆盖。用每个轴上起点和终点后一位划分的区间合并，只核对并集体积。
function union(boxes,axis,budget){
    if(!boxes.length)return 0n
    if(axis===boxes[0].length)return 1n
    if(boxes.length===1)return volume(boxes[0].slice(axis))
    const cuts=[...new Set(boxes.flatMap(b=>[b[axis][0],b[axis][1]+1n]))].sort((a,b)=>a<b?-1:a>b?1:0)
    budget(cuts.length*boxes.length)
    let total=0n
    for(let i=1;i<cuts.length;i++){
        const x=cuts[i-1]
        total+=(cuts[i]-x)*union(boxes.filter(b=>b[axis][0]<=x&&x<=b[axis][1]),axis+1,budget)
    }
    return total
}
function strict(text,newProject,budget){
    const specs=approval(text,newProject,budget)
    for(const [name,t] of newProject.tables){
        const rows=specs.get(name)||[]
        budget(rows.length*t.rows.length*t.axes.length)
        for(const r of rows)for(const act of t.rows){
            if(!overlaps(r.box,act.box))continue
            requireThat(act.value===r.value&&(r.reason===undefined||act.reason===r.reason),name+' 与独立结果约定不符','E306')
        }
        requireThat(union(rows.map(r=>r.box),0,budget)===domain(t),name+' 的约定漏写输入','E307')
    }
}
function authorized(text,project,name,deltas,budget){
    const approved=approval(text,project,budget,name).get(name)
    const permitted=disjoint(approved,budget,'限改')
    let changed=0n, common=0n
    for(const {box,a,b} of deltas){
        budget(approved.length*box.length)
        changed+=volume(box)
        for(const p of approved){
            const intersection=meet(p.box,box)
            if(!intersection)continue
            common+=volume(intersection)
            requireThat(p.value===b.value&&(p.reason??a.reason)===b.reason,'新值或依据不符合限改约定','E206')
        }
    }
    requireThat(common===changed,'越界改动 '+String(changed-common)+' 种输入','E206')
    requireThat(common===permitted,'约定中还有 '+String(permitted-common)+' 种输入没有改动','E206')
}
function condition(a,[lo,hi]){
    if(lo===hi)return display(a,lo)
    if(lo===a.range[0]&&hi===a.range[1])return '任意'
    if(lo===MIN)return '至多 '+display(a,hi)
    if(hi===MAX)return '满 '+display(a,lo)
    return display(a,lo)+' 至 '+display(a,hi)
}
function compare(oldText,newText,name,opts={}){
    const budget=limit(),old=parse(oldText,budget),fresh=parse(newText,budget)
    const oldTable=old.tables.get(name),t=fresh.tables.get(name)
    requireThat(t&&oldTable,'找不到表 '+name,'E204')
    const key=x=>JSON.stringify([x.axes,x.result],(_,v)=>typeof v==='bigint'?String(v):v)
    requireThat(key(t)===key(oldTable),'两张表的签名不一致','E107')
    if(opts.spec!==undefined)strict(opts.spec,fresh,budget)
    const deltas=[],regions=[],samples=[]
    const counts={resultRegions:0,reasonRegions:0,records:0,resultRecords:0,reasonRecords:0}
    let valueCount=0n,reasonCount=0n,bytes=0
    budget(t.axes.length*t.rows.length*oldTable.rows.length)
    for(const [i,a] of oldTable.rows.entries())for(const [j,b] of t.rows.entries()){
        if(equal(a,b))continue
        const box=meet(a.box,b.box)
        if(!box)continue
        requireThat(regions.length<4096,'变化区域过多','E203')
        const points=volume(box),result=a.value!==b.value
        deltas.push({a,b,box})
        if(result){valueCount+=points;counts.resultRegions++}else{reasonCount+=points;counts.reasonRegions++}
        const call=f=>name+'（'+box.map((x,k)=>f(t.axes[k],x)).join('，')+'）'
        const witness=call((axis,[lo,hi])=>snapshot(axis,max(lo,min(hi,0n))))
        const sample='    断言 '+witness+' == '+snapshot(t.result,b.value)+'\n    断言 依据（'+witness+'） == '+JSON.stringify(b.reason)
        const region={index:regions.length+1,kind:result?'result':'reason',condition:call(condition),witness,
            before:display(t.result,a.value),after:display(t.result,b.value),oldReason:a.reason,newReason:b.reason,
            oldAt:a.loc,newAt:b.loc,oldRow:i+1,newRow:j+1,points:String(points)}
        bytes+=Buffer.byteLength(sample+JSON.stringify(region))
        requireThat(bytes<=4*1024*1024,'变化明细超过核规预算','E203')
        samples.push(sample)
        regions.push(region)
    }
    if(opts.permit!==undefined)authorized(opts.permit,fresh,name,deltas,budget)
    if(opts.gate==='禁止变化')requireThat(deltas.length===0,'存在变化','E206')
    if(opts.gate==='禁止改值')requireThat(valueCount===0n,'存在结果变化','E206')
    const changes=[]
    if(opts.records!==undefined){
        const [columns,...rows]=opts.records
        requireThat(columns&&columns.every(Boolean)&&new Set(columns).size===columns.length&&rows.length<=50000,'表头无效或超过五万行','E112')
        const idx=t.axes.map(a=>columns.indexOf(a.name))
        requireThat(idx.every(x=>x>0),'请保留首列编号及所有规则列','E112')
        budget(rows.length*(t.rows.length+oldTable.rows.length)*t.axes.length)
        const links=new Map(regions.map(x=>[x.oldRow+'-'+x.newRow,x]))
        for(const row of rows){
            const n=++counts.records
            requireThat(row.length===columns.length&&idx.every(k=>row[k].trim()&&Array.from(row[k].trim()).length<=512),'记录列数不符或单元格无效','E112')
            const cells=idx.map(k=>row[k])
            const a=check(oldTable,cells),b=check(t,cells)
            const hit=links.get(a.row+'-'+b.row)
            if(!hit)continue
            if(hit.kind==='result')counts.resultRecords++
            else counts.reasonRecords++
            changes.push({record:n,id:row[0],region:hit.index})
        }
    }
    const tests=samples.length?'测试 '+JSON.stringify(name+' 变更样本')+' {\n'+samples.join('\n')+'\n}\n':''
    const cardinality={total:String(domain(t)),resultChanged:String(valueCount),reasonOnly:String(reasonCount),unchanged:String(domain(t)-valueCount-reasonCount)}
    return {name,parameters:t.axes.map(a=>a.name),cardinality,counts,regions,changes,tests}
}
module.exports={parse,check,compare}
