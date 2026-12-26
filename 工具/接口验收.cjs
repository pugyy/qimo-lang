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
    const proof={schema:'qimo/contract-review/1',checks,declarations:sha(hist),rules:sha(rules),examples:sha(snap)}
    if(report)fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'})
    console.log('接口验收通过',checks,'次命令，终端快照',proof.examples)
}finally{fs.rmSync(work,{recursive:true,force:true,maxRetries:3})}
