// 两个工具须能独立制作并互相审阅同一份接口基线。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const {spawnSync} = require('node:child_process')
const [tool,report] = process.argv.slice(2)
assert(tool,'用法 node 工具/接口验收.cjs qimo路径 [新报告.json]')
const work = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-review-'))
const file = f => path.join(work,f)
const save = (f,v) => {fs.writeFileSync(file(f),typeof v==='string'?v:JSON.stringify(v),{flag:'wx'});return file(f)}
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const read = f => JSON.parse(fs.readFileSync(f))
let checks = 0
function call(code,...args){
    const p = spawnSync(path.resolve(tool),args,{input:'',encoding:'utf8',timeout:100000,windowsHide:true,maxBuffer:4<<20})
    if(p.error)throw p.error
    const log = (p.stdout+p.stderr).replaceAll('\r','').trim()
    assert.equal(p.signal,null,log)
    assert(code?p.status>0 && log.includes(code):p.status===0, args.join(' ')+'\n'+log)
    ++checks
    return log
}
const q = (...args)=>call('',...args)
try {
    const old='示例/小书房/原案.qm'
    const now='示例/小书房/借期.qm'
    const contract='示例/小书房/借期.qmc'
    assert.match(q('契单','示例/小书房'),/借期/)
    q('守约',now,contract)
    q('严守','示例/小书房',contract)
    q('严守','示例/精确计费.qm','示例/精确计费.qmc')
    const original = fs.readFileSync(old,'utf8')
    const before = save('原.qm',original)
    const hist = file('声明.json')
    const rules = file('规则.json')
    q('接口快照',before,hist)
    q('接口快照',before,rules,'--行为')
    assert.equal(read(hist).Format,2)
    assert.equal(read(rules).Format,3)
    assert(!fs.readFileSync(rules,'utf8').includes(work))
    assert.deepEqual(read(hist).Exports,read(rules).Exports)
    q('兼容',now,hist)
    q('兼容',before,hist,'--行为',old)
    call('E403','兼容',now,hist,'--行为',old)
    call('E403','兼容',before,rules)
    call('E403','兼容',now,rules,'--行为')
    call('E403','兼容',save('仅说明.qm',original.replace('教学备课','依据变了')),rules,'--行为')
    call('E403','兼容',before,save('缺损.json',{...read(rules),Rules:[]}),'--行为')
    fs.unlinkSync(before)
    assert.match(q('兼容',old,rules,'--行为'),/1 张表/)
    q('兼容','示例/寄单','docs/寄单接口.json')
    q('兼容','示例/寄单','docs/寄单行为.json','--行为')
    const src='函数 复述（原：文本） → 文本 { 返回 原 }\n输出（复述（参数（）[0]））\n'
    const terminal=save('传参.qm',src)
    const examples=[{name:'书名有空格',args:['书籍 🙂']},{name:'实参原样',args:['--受信']},{name:'空串参数',args:['']}]
    const cases=save('参数.json',examples)
    const snap=file('终端.json')
    q('接口快照',terminal,snap,'--行为',cases)
    const expected=read(snap)
    assert.deepEqual(expected.Examples,examples.map(e=>({...e,stdout:e.args[0]+'\n',stderr:''})))
    const hash=sha(snap)
    assert.match(q('兼容',terminal,snap,'--行为'),/3 组终端样本/)
    call('E403','兼容',terminal,snap)
    call('E403','兼容',save('另稿.qm',src.replace('返回 原','返回 原 + “!”')),snap,'--行为')
    call('E403','接口快照',terminal,file('重名.json'),'--行为',save('重复.json',[examples[1],examples[1]]))
    call('E305','接口快照','示例/借墨',file('外部.json'),'--行为',cases)
    for(const f of ['重名.json','外部.json'])assert(!fs.existsSync(file(f)))
    assert.equal(sha(snap),hash)
    // Protect the rule table and the delivered file even if stdout does not change.
    const orders=file('订单复核.json')
    q('接口快照','示例/寄单',orders,'--行为','docs/寄单样本.json')
    assert.equal(sha(orders),sha('docs/寄单文件快照.json'))
    assert(!fs.readFileSync(orders,'utf8').includes(work))
    assert.match(q('兼容','示例/寄单',orders,'--行为'),/2 组文件样本/)
    call('E403','兼容','示例/寄单',orders)
    const paper=read(orders)
    assert.equal(paper.Format,4)
    assert.deepEqual(paper.Examples,[])
    assert.deepEqual(paper.FileExamples.map(r=>r.sample),read('docs/寄单样本.json').cases)
    const tampered=structuredClone(paper)
    tampered.FileExamples[1].sha256='0'.repeat(64)
    call('E403','兼容','示例/寄单',save('错摘要.json',tampered),'--行为')
    call('E403','兼容','示例/寄单',save('空文件批.json',{...paper,FileExamples:[]}),'--行为')
    call('E403','兼容','示例/寄单',save('合并协议.json',{...paper,Examples:expected.Examples}),'--行为')
    const stable='权限（文件，终端）\n写入（“结果.csv”，“123.45”）\n输出（“已生成”）\n'
    const writer=save('出账.qm',stable)
    const changed=save('改账.qm',stable.replace('123.45','123.46'))
    const sample={name:'同样的终端输出',args:[],inputs:[],output:'结果.csv'}
    const plan=(name,v)=>save(name,{schema:'qimo/fixtures/1',cases:[v]})
    const golden=file('出账.json')
    q('接口快照',writer,golden,'--行为',plan('出账样本.json',sample))
    assert.match(q('兼容',writer,golden,'--行为'),/1 组文件样本/)
    assert.match(call('E403','兼容',changed,golden,'--行为'),/结果.csv.*内容不一致/)
    const binary=Buffer.from([0,255,0,128,1,2,3,79])
    const fixture={name:'无损复制',args:['原始.dat','复制.dat'],inputs:[{name:'原始.dat',encoding:'base64',content:binary.toString('base64')}],output:'复制.dat'}
    const copy=file('复制.json')
    q('接口快照','示例/分块复制.qm',copy,'--行为',plan('复制样本.json',fixture))
    assert.equal(read(copy).FileExamples[0].sha256,crypto.createHash('sha256').update(binary).digest('hex'))
    q('兼容','示例/分块复制.qm',copy,'--行为')
    let n=0
    for(const spec of [
        {...sample,output:'../结果.csv'}, {...sample,output:'con.csv'}, {...sample,output:'结:果'},
        {...sample,output:'未生成.txt'}, {...sample,output:'结果.csv.'},
        {...sample,inputs:[{name:'结果.csv',encoding:'utf8',content:'冲突'}]},
        {...sample,inputs:[{name:'1',encoding:'base64',content:'aGVsbG8'}]},
        {...sample,inputs:[{name:'1',encoding:'path',content:'主程序.qm'}]},
        {...sample,inputs:[{name:'../A',encoding:'utf8',content:''}]},
        {...sample,inputs:['a','A'].map(name=>({name,encoding:'utf8',content:''}))},
        {...sample,inputs:Array.from({length:9},(_,i)=>({name:'A'+i,encoding:'utf8',content:''}))}
    ]) {
        const baseline=file('拒绝'+(++n)+'.json')
        call('E403','接口快照',writer,baseline,'--行为',plan('无效样本'+n+'.json',spec))
        assert(!fs.existsSync(baseline))
    }
    assert.equal(sha(orders),sha('docs/寄单文件快照.json'))
    const files={orders:sha(orders),copy:sha(copy),golden:sha(golden)}

    const proof={schema:'qimo/contract-review/1',checks,files,declarations:sha(hist),rules:sha(rules),examples:sha(snap)}
    if(report)fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'})
    console.log('接口验收通过',checks,'次命令，终端快照',proof.examples,'文件快照',files.orders)
}finally{fs.rmSync(work,{recursive:true,force:true,maxRetries:3})}
