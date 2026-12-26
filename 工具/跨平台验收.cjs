// 三个主机和 Windows 自举工具运行相同的源码、输入、期望与负例。只需 Node 内置模块。
'use strict'
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tool = path.resolve(process.argv[2] || 'qimo.exe')
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-platform-'))
const file = x => path.join(temp,x)
const digest = b => createHash('sha256').update(b).digest('hex')
function run(args, expected='', input='') {
    const r = spawnSync(tool, args, {timeout:95000, windowsHide:true, input, encoding:'utf8',maxBuffer:16<<20})
    if (r.error) throw r.error
    const out = (r.stdout+r.stderr).replaceAll('\r\n','\n').trim()
    assert.equal(r.signal,null,out)
    assert.ok(expected ? r.status!==0 && out.includes(expected) : r.status===0, args.join(' ')+'\n'+out.slice(0,1400))
    return out
}
function material(name,text) {
    const p=file(name)
    fs.mkdirSync(path.dirname(p),{recursive:true})
    fs.writeFileSync(p,text,{flag:'wx'})
    return p
}
function catalog(){
    const rows=[]
    for(const name of fs.readdirSync('示例')){
        const p='示例/'+name
        if(name.endsWith('.qm')||fs.existsSync(p+'/契墨.json'))rows.push(p)
        if(['算法','规则审稿'].includes(name))for(const sub of fs.readdirSync(p))if(sub.endsWith('.qm'))rows.push(p+'/'+sub)
    }
    for(const name of fs.readdirSync('扩展'))if(name.endsWith('.qm'))rows.push('扩展/'+name)
    rows.push('docs/借书.qm')
    return rows.sort()
}
function verifyCatalog() {
    const rows = []
    let built=0, excluded=0, tested=0
    for (const [n,p] of catalog().entries()) {
        const check=JSON.parse(run(['目标',p,'--json']))
        for(const isTest of [false,true]){
            if(isTest&&p.includes('/规则审稿/')) continue // 只有规则声明，没有测试入口
            const name = isTest?'tests':'main'
            const cfg=check[name]
            const args=['网编',p,file(n+name+'.wasm'),...(isTest?['--测试']:[])]
            const item={source:p,entry:name,permissions:cfg.permissions}
            const r=spawnSync(tool,args,{timeout:95000,encoding:'utf8',windowsHide:true})
            if (r.error) throw r.error
            const log=r.stdout+r.stderr
            if(r.status!==0){
                assert.ok(!r.signal&&log.includes('E305'),p+' '+name+'\n'+log)
                assert.ok(cfg.advice.length>0)
                item.unavailable=log.trim().split('\n')[0]
                excluded++
            }else{
                assert.ok(cfg.wasiPermissionsOK,p)
                const b=fs.readFileSync(args[2])
                assert.ok(WebAssembly.validate(b),p)
                item.wasmSHA256=digest(b)
                built++
                if(isTest&&!p.includes('/规则审稿/')&&!p.endsWith('/反例.qm')){
                    assert.match(run(['测试',p]),/测试完成/)
                    tested++
                }
            }
            rows.push(item)
        }
    }
    const result={schema:'qimo/platform/1',built,excluded,tested,rows}
    if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(result,null,2)+'\n',{flag:'wx'})
    assert.ok(built>=59&&tested>=25,'可用入口明显减少')
    console.log('目标核对',built,'个 WASI 入口已编译，',tested,'份测试完成，',excluded,'个入口有明确平台限制')
}
function diagnostics() {
    const chinese=JSON.parse(run(['说明','--json']))
    const english=JSON.parse(run(['说明','--en','--json']))
    const codes=xs=>xs.map(x=>x.code).sort()
    assert.deepEqual(codes(chinese),codes(english))
    assert.ok(english.length>=41 && new Set(codes(english)).size===english.length)
    assert.ok(english.every(x=>/^[A-Z]/.test(x.title)&&x.remedy.length>16))
    const bad=material('诊断/类型错.qm','令 书：整数 = “书”\n')
    const a=JSON.parse(run(['检查',bad,'--json'],'E107'))
    const b=JSON.parse(run(['检查',bad,'--en','--json'],'E107'))
    assert.equal(b.schema,'qimo/check/1')
    assert.equal(b.ok,false)
    const x=a.diagnostics[0], y=b.diagnostics[0]
    assert.equal(y.originalMessage,x.message)
    assert.match(y.message,/Type, binding or argument mismatch/)
    assert.equal(y.line,1)
    assert.equal(y.column,8)
    assert.equal(y.file,x.file)
    const missing=JSON.parse(run(['检查',file('诊断/无文件.qm'),'--json','--en'],'E402'))
    assert.equal(missing.diagnostics[0].code,'E402')
    const badImport=material('诊断/模块.qm','引入 “未提交.qm”\n')
    assert.equal(JSON.parse(run(['检查',badImport,'--json','--en'],'E402')).diagnostics[0].code,'E402')
    const invalid=JSON.parse(run(['检查',bad,'--other','--json','--en'],'E001'))
    assert.equal(invalid.diagnostics[0].code,'E001')
    const good=JSON.parse(run(['检查','示例/小书房','--en','--json']))
    assert.ok(good.ok&&good.sources===2&&good.rules===1)
    const lexical=material('诊断/词法.qm','输出（“未闭合）\n')
    const l=JSON.parse(run(['检查',lexical,'--en','--json'],'E101'))
    assert.equal(l.diagnostics[0].code,'E101')
    assert.equal(l.diagnostics[0].line,1)
    console.log('中英文错误编号、原文、位置、权限分析和路径诊断一致')
}

function main(){
    diagnostics()
    const version=JSON.parse(run(['版本','--json']))
    const portable=version.schema==='qimo/portable/1'
    if(portable){
        const expected={win32:'windows',linux:'linux',darwin:'darwin'}[process.platform]+'-'+(process.arch==='x64'?'amd64':process.arch)
        assert.equal(version.target,expected)
    }
    console.log(version.target,version.version,version.isolation||'Windows 原生')
    assert.equal(version.version,'1.0.0')
    assert.ok(run(['自检']).includes('通过'))
    assert.equal(run(['运行','docs/借书.qm']),'7册')
    assert.equal(run(['运行','示例/小书房']),'在架 7册\n教师借普通书 60天 教学备课')
    assert.match(run(['测试','示例/小书房']),/通过 4 个分区/)
    assert.match(run(['反推','示例/小书房','借期','7天']),/工具书/)
    assert.match(run(['反推','示例/小书房','借期','60天']),/教师.*普通书/)
    assert.equal(run(['运行','示例/整单出借.qm']),'库存不足 整单未借出 1册 0\n借出 2 山海经、诗经')
    assert.match(run(['测试','示例/整单出借.qm']),/失败回执仍然写回/)
    const base=['变更','示例/小书房/原案.qm','示例/小书房','借期','--限改','示例/小书房/只改教师.qmc']
    const change=JSON.parse(run([...base,'--明细','示例/小书房/借阅.csv','--严约','示例/小书房/借期.qmc','--json']))
    assert.ok(change.ok&&change.gate.includes('SHA-256'))
    assert.deepEqual(change.changes,[{record:2,id:'J002',region:1}])
    assert.deepEqual(change.regions.map(r=>[r.before,r.after]),[['45天','60天']])
    const wrong=material('错批.qmc','约定 借期（教师，普通书） == 59天\n')
    const failure=JSON.parse(run([...base.slice(0,5),wrong,'--json'],'不符合约定'))
    assert.equal(failure.ok,false)
    run(['测试','示例/反例.qm'],'E301')
    const unit=material('单位错.qm','单位 册\n单位 天\n输出（3册 + 1天）\n')
    run(['检查',unit],'E107')
    const host=JSON.parse(run(['目标','示例/借墨','--json']))
    assert.equal(host.main.wasiPermissionsOK,false)
    assert.equal(host.tests.appContainerPermissionsOK,true)
    run(['网编','示例/借墨',file('不可用.wasm')],'E305')
    assert.ok(!fs.existsSync(file('不可用.wasm')))
    const read=material('读入.qm','输出（输入（））\n')
    assert.equal(run(['运行',read],'','契墨🙂\n'),'契墨🙂')
    const locked=fs.readFileSync('示例/并行索引/契墨.lock')
    material('锁/契墨.lock',locked)
    material('锁/主程序.qm','引入 “@计词” 为 词库\n输出（1）\n')
    material('锁/包/计词.qm','# 改动后不应被接受\n')
    run(['检查',file('锁')],'E401')
    console.log('通过  借书、整单还原、限改、反推、输入、契约、权限、锁与负例')
    if(process.argv[3])verifyCatalog()
}
try{main()}finally{fs.rmSync(temp,{recursive:true,force:true})}
