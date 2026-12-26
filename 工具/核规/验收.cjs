// 只把紧凑的规则模块交给独立读表实现。核对器也要有负例，尤其是借用旧的批准文件和改动报告字段。
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const {parse,compare}=require('./核验.cjs')
const {readReport}=require('../独立核规.cjs')
module.exports=function({material,run}){
    const review=(args,err)=>{
        const r=spawnSync(process.execPath,[path.join(__dirname,'../独立核规.cjs'),...args],{windowsHide:true,encoding:'utf8',timeout:20000})
        if(r.error)throw r.error
        assert.equal(r.signal,null)
        if(err){
            assert.notEqual(r.status,0,r.stdout)
            assert.match(r.stderr,err)
        }else{
            assert.equal(r.status,0,r.stderr)
            assert.equal(r.stderr,'')
            return JSON.parse(r.stdout)
        }
    }
    const book='示例/小书房/'
    const args=[book+'原案.qm',book+'借期.qm','借期','--限改',book+'只改教师.qmc','--明细',book+'借阅.csv','--严约',book+'借期.qmc']
    const original=run(['变更',...args,'--json'])
    const target=material('待核变更单.json',original)
    const inspect=[...args,'--核对',target,'--json']
    const passed=review(inspect)
    assert.equal(passed.checkedReport.length,64)
    assert.deepEqual(passed.changes,[{record:2,id:'J002',region:1}])
    const alterations=[
        q=>q.cardinality.resultChanged='2',
        q=>q.cardinality.unchanged='4',
        q=>q.regions[0].oldRow=2,
        q=>q.regions[0].after='61天',
        q=>q.regions[0].newReason='借口',
        q=>q.regions[0].witness='非法样本',
        q=>q.changes[0].id='J003',
        q=>q.tests+='\n输出（“后加”）',
        q=>q.gate='',
        q=>q.source.oldSHA256=q.source.newSHA256,
        q=>q.source.csvSHA256='',
        q=>q.ok=false,
        q=>q.newField=true
    ]
    for(const change of alterations){
        const report=JSON.parse(original)
        change(report)
        fs.writeFileSync(target,JSON.stringify(report))
        review(inspect,/E403/)
    }
    assert.throws(()=>readReport(original.replace('{','{"ok":true,')),/E403/)
    const old='示例/规则审稿/原方案.qm',fresh='示例/规则审稿/候选.qm'
    const charge=review([old,fresh,'运费','--json'])
    assert.equal(charge.cardinality.resultChanged,'30')
    assert.equal(charge.cardinality.reasonOnly,String((1n<<63n)-80n))
    const fixed=(boundary,sum,reason)=>'单位 元\n常量 界 = 定点（'+boundary+'元）\n规则 运费（额：定点[元] 精度 2） → 定点[元] 精度 2\n    保证 随 额 不增\n    保证 随 额 每步变化不超过 5.00元\n{\n    当 未满 界 则 '+sum+'元 因 “低”\n    当 满 界 则 0.00元 因 “'+reason+'”\n}\n'
    const a=fixed('50.00','4.25','免'), b=fixed('49.99','4.25','免')
    const fixedArgs=[material('旧价.qm',a),material('新价.qm',b),'运费',
        '--限改',material('一分.qmc','约定 运费（49.99元） == 0元 因 “免”\n'),
        '--明细',material('计费.csv','单号,额\r\n"甲,""元""",49.99\r\n乙,50.00元\r\n')]
    const one=review([...fixedArgs,'--核对',material('计费.json',run(['变更',...fixedArgs,'--json'])),'--json'])
    assert.equal(one.cardinality.resultChanged,'1')
    assert.deepEqual(one.changes,[{record:1,id:'甲,"元"',region:1}])
    assert.equal(one.regions[0].witness,'运费（定点（49.99元））')
    assert.throws(()=>parse(a.replace('当 满 界','当 超过 界')),/E201/)
    assert.throws(()=>parse(a.replace('当 未满 界','当 至多 界')),/E202/)
    assert.throws(()=>parse(a.replace('未满 界','未满 -92233720368547758.08元')),/E203/)
    assert.throws(()=>parse(a.replace('不增','不减')),/E205/)
    assert.throws(()=>parse(a.replace('5.00元','4.24元')),/E205/)
    assert.throws(()=>parse(a.replace('4.25元','4.251元')),/E114/)
    assert.throws(()=>parse(a+'输出（7）\n'),/E100/)
    const permit='约定 运费（49.99元） == 0元 因 “免”\n'
    assert.throws(()=>compare(a,b,'运费',{permit:permit+permit}),/E206/)
    assert.throws(()=>compare(a,b,'运费',{permit:permit.replace('49.99元','49.98元 至 49.99元')}),/E206/)
    assert.throws(()=>compare(a,b,'运费',{permit:permit.replace('49.99元','49.98元')}),/E206/)
    assert.throws(()=>compare(a,b,'运费',{permit:permit.replace(' 因 “免”','')}),/E206/)
    assert.throws(()=>compare(a,b,'运费',{spec:permit}),/E307/)
    // 即使一处用多张表格拆开，结果与授权的并集仍可相等。上下界精确到 64 位整数端点。
    const mixed=rows=>'规则 混合（甲：整数，乙：整数） → 整数 {\n'+rows.join('\n')+'\n}\n'
    const first=mixed(['当 任意，任意 则 0 因 “常规”'])
    const last=mixed(['当 未满 0，任意 则 0 因 “常规”','当 满 0，任意 则 1 因 “常规”'])
    const policy='约定 混合（满 0，未满 0） == 1\n约定 混合（满 0，满 0） == 1\n'
    const count=compare(first,last,'混合',{permit:policy,spec:policy+'约定 混合（未满 0，任意） == 0\n'})
    assert.equal(count.cardinality.resultChanged,String(1n<<127n))
    console.log('通过  独立核规、精度与趋势、限改双向包含、明细和 14 种报告异常')
}
