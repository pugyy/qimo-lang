// 为纯函数生成带前提、短路和提前返回的保证。只对工具执行体检，不执行生成的应用。
// 每个编号独立播种。遇到反例时可用相同 --seed 加 --start 编号 --count 1 重现。
'use strict'
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')

function options(args) {
    const settings = {start:0,count:4096,batch:96,seed:20261228}
    const limits = {start:0x7fffffff,count:1000000,batch:256,seed:0xffffffff}
    const seen = new Set()
    for (let i=0;i<args.length;i+=2) {
        const flag=args[i], name=flag.slice(2), value=args[i+1]
        assert.ok(flag.startsWith('--') && value && !seen.has(flag),'选项缺值或重复 '+flag)
        seen.add(flag)
        if (name==='report' || name==='tool') settings[name]=path.resolve(value)
        else {
            assert.ok(Object.hasOwn(limits,name) && /^(0|[1-9]\d*)$/.test(value),'无效参数 '+flag)
            const n=Number(value)
            assert.ok(n<=limits[name] && (n>0 || name==='start' || name==='seed'),'参数越界 '+flag)
            settings[name]=n
        }
    }
    assert.ok(settings.tool,'用法 node 工具/契约差分.cjs --tool 开发工具 [--count 4096] [--seed 种子] [--start 编号] [--batch 96] [--report 新文件.json]')
    assert.ok(!settings.report || !fs.existsSync(settings.report),'报告已存在')
    return settings
}

const min=-(1n<<63n), max=(1n<<63n)-1n
const names=['甲','乙','丙']
const ends=[0n,1n,-1n,2n,-3n,3n,min,min+1n,max,max-1n]
const overflow=Symbol('int64 overflow')
function checked(v) {
    if (v<min || v>max) throw overflow
    return v
}
// 每个子式单独检查有符号范围。两个逻辑操作保持短路顺序。
const ops={
    '+':(x,y)=>checked(x+y), '-':(x,y)=>checked(x-y), '*':(x,y)=>checked(x*y),
    '>':(x,y)=>x>y, '>=':(x,y)=>x>=y, '<':(x,y)=>x<y, '<=':(x,y)=>x<=y,
    '==':(x,y)=>x===y, '!=':(x,y)=>x!==y
}
const node=(text,run)=>({text,run})
const literal=v=>node('('+v+')',()=>v)
const variable=n=>node(n,m=>m[n])
function binary(a,op,b) {
    return node('('+a.text+' '+op+' '+b.text+')',
        op==='且' ? m=>a.run(m)&&b.run(m) : op==='或' ? m=>a.run(m)||b.run(m) :
        m=>ops[op](a.run(m),b.run(m)))
}

// 管道优先级低于“且”和“或”。左边整体是反转的实参，不能单独拿左项做证据。
const helper='函数 反转（值：布尔） → 布尔 { 返回 非 值 }\n'
function pipeline(left,op,right,symbol) {
    const input=binary(left,op,right)
    return node('('+left.text+' '+op+' '+right.text+' '+symbol+' 反转（）)',m=>!input.run(m))
}
function sample(seed,id) {
    let state=((seed^Math.imul(0x9e3779b1,id+1))>>>0) || 0x6d2b79f5
    function next(n) {
        state^=state<<13
        state^=state>>>17
        state^=state<<5
        return (state>>>0)%n
    }
    const pick=a=>a[next(a.length)]
    function expr(d,post) {
        if (d>0 && next(3)!==0) {
            if (!next(6)) {
                const v=expr(d-1,post)
                return node('(-'+v.text+')',m=>checked(-v.run(m)))
            }
            const op=pick(['+','-','+','-','*'])
            return binary(expr(d-1,post),op,op==='*'?literal(pick(ends)):expr(d-1,post))
        }
        if (!next(4)) return literal(pick(ends))
        return variable(pick(post?names.concat(['结果','结果']):names))
    }
    function predicate(d,post=false) {
        if (d>0 && next(3)!==0) {
            const a=predicate(d-1,post)
            if (!next(5)) return node('非('+a.text+')',m=>!a.run(m))
            return binary(a,pick(['且','或']),predicate(d-1,post))
        }
        return binary(expr(next(3),post),pick(['<=','>=','<','>','==','!=']),expr(next(2),post))
    }
    // 选三个各含七个整数的闭区间。至少一个输入能正常返回，避免把空域算成通过。
    for (let attempt=0;attempt<64;attempt++) {
        const starts=names.map(()=>pick([-3n,-3n,-3n,min,max-6n]))
        const guards=names.map((x,n)=>binary(binary(variable(x),'>=',literal(starts[n])),
            '且',binary(variable(x),'<=',literal(starts[n]+6n))))
        let pre=guards.reduce((a,b)=>binary(a,'且',b))
        let extra=predicate(2), branch=predicate(2)
        const pipe=id%13
        if (pipe===0) extra=pipeline(binary(variable('甲'),'>',literal(0n)),'且',node('真',()=>true),'|>')
        if (pipe===1) branch=pipeline(branch,'且',node('真',()=>true),'▷')
        if (next(3) || pipe===0) pre=binary(pre,'且',extra)
        const sum=binary(variable('甲'),pick(['+','-']),variable('乙'))
        const ret=pick([expr(2),variable('甲'),sum,variable('乙')])
        const alt=next(3) && pipe!==1?undefined:pick([variable('丙'),expr(2)])
        const res=variable('结果')
        let post=predicate(2,true)
        switch (next(9)) {
        case 0: post=binary(ret,'==',res); break
        case 1: post=binary(post,'或',extra); break
        case 2: post=binary(binary(expr(2,true),'==',res),'或',binary(res,'==',ret)); break
        case 3: post=binary(binary(res,'==',ret),'或',post); break
        case 4: post=binary(sum,pick(['==','!=','>','>=','<=','<']),literal(pick(ends))); break
        case 5: {
            const increased=binary(res,'+',literal(pick([min,max,1n,-1n])))
            post=binary(binary(increased,'>',res),'或',binary(ret,'==',res))
            break
        }
        case 6: post=binary(branch,'且',post); break
        }
        if (pipe===2) post=pipeline(binary(res,'==',res),'或',node('假',()=>false),'▷')
        if (pipe===3) post=pipeline(post,pick(['且','或']),predicate(1,true),'|>')
        const [x,y,z]=starts
        const model={returns:0,failed:0,overflow:0}
        let witness
        for (let a=x;a<x+7n;a++) for (let b=y;b<y+7n;b++) for (let c=z;c<z+7n;c++) {
            const m={甲:a,乙:b,丙:c}
            try {
                if (!pre.run(m)) continue
                m.结果=(alt && branch.run(m)?alt:ret).run(m)
            } catch (e) {
                if (e!==overflow) throw e
                continue  // 在要求或函数体中止，未到达保证。
            }
            model.returns++
            let reason
            try {
                if (post.run(m)) continue
                reason='保证为假'
                model.failed++
            } catch (e) {
                if (e!==overflow) throw e
                reason='保证求值越界'
                model.overflow++
            }
            witness ||= [a,b,c,m.结果,reason].join(' ')
        }
        if (!model.returns) continue
        let text='函数 证检'+id+'（甲：整数，乙：整数，丙：整数） → 整数\n    要求 '+pre.text+'\n    保证 '+post.text+'\n{\n'
        if (alt) text+='    若 '+branch.text+' { 返回 '+alt.text+' }\n'
        text+='    令 取数：整数 = '+ret.text+'\n    返回 取数\n}\n'
        return {text,model,witness,id,branched:!!alt,piped:pipe<4}
    }
    throw Error('无法生成有返回路径的函数 '+id)
}

function verify(o,dir) {
    const source=createHash('sha256'), model=createHash('sha256'), result=createHash('sha256')
    const file=path.join(dir,'条件.qm')
    source.update(helper)
    const stats={returns:0,failed:0,overflow:0,branched:0,piped:0,valid:0,proven:0}
    for (let i=0;i<o.count;i+=o.batch) {
        const group=Array.from({length:Math.min(o.batch,o.count-i)},(_,j)=>sample(o.seed,o.start+i+j))
        fs.writeFileSync(file,helper+group.map(x=>x.text).join('\n')+'\n输出（0）\n')
        const p=spawnSync(o.tool,['体检',file,'--json'],{encoding:'utf8',windowsHide:true,
            timeout:180000,maxBuffer:32<<20})
        if (p.error) throw p.error
        assert.equal(p.status,0,'批次从 '+(o.start+i)+' 开始\n'+(p.stdout+p.stderr).slice(0,1000))
        const doc=JSON.parse(p.stdout)
        assert.equal(doc.总计,group.length)
        assert.equal(doc.条款.length,group.length)
        assert.equal(doc.已证,doc.条款.filter(x=>x.已证).length)
        for (const [j,row] of group.entries()) {
            const v=doc.条款[j]
            assert.equal(v.函数名,'证检'+row.id)
            assert.equal(typeof v.已证,'boolean')
            if (v.已证 && row.witness)
                throw Error('错误消除保证 --seed '+o.seed+' --start '+row.id+' --count 1\n'+row.text+row.witness)
            source.update(row.text)
            model.update(JSON.stringify(row.model)+'\n')
            result.update(v.已证?'1':'0')
            for (const k of ['returns','failed','overflow']) stats[k]+=row.model[k]
            if (row.branched) stats.branched++
            if (row.piped) stats.piped++
            if (!row.witness) stats.valid++
            if (v.已证) stats.proven++
        }
        if (!((i+o.batch)%(o.batch*100))) console.log('已核对',i+group.length)
    }
    if (o.count>=4096) assert.ok(stats.failed && stats.overflow && stats.branched && stats.piped && stats.proven,
        '生成器需要同时覆盖假保证、越界、分支、管道和可证明程序')
    return {schema:'qimo/contract-diff/1',tool:createHash('sha256').update(fs.readFileSync(o.tool)).digest('hex'),
        seed:o.seed,start:o.start,count:o.count,batch:o.batch,domainSize:343,...stats,
        sourceSHA256:source.digest('hex'),modelSHA256:model.digest('hex'),resultSHA256:result.digest('hex')}
}

const o=options(process.argv.slice(2))
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-contract-'))
try {
    const report=verify(o,dir)
    if (o.report) fs.writeFileSync(o.report,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    console.log('通过  保证差分',report.count,'个函数，',report.returns,'条到达保证的路径，',
        report.failed,'次不成立，',report.overflow,'次越界，',report.proven,'条已证')
} finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})
}
