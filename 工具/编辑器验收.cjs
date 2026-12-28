'use strict'
const {spawn,execFileSync}=require('node:child_process')
const fs=require('node:fs'), os=require('node:os'), path=require('node:path')
const assert=require('node:assert/strict')
const inputs=process.argv.slice(2)
const english=inputs.at(-1)==='--en'
if(english)inputs.pop()
const [bin,exe,dev=path.resolve('编辑器/VSCode')]=inputs.map(p=>path.resolve(p))
if(!bin||!exe) throw Error('node 工具/编辑器验收.cjs Code的绝对路径 qimo的路径 [扩展开发目录] [--en]')
const root=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-vscode-'))
const profile=path.join(root,'profile'), demo=path.join(root,'demo')
const extensions=path.join(root,'extensions')
const record=path.join(root,'result.log')
for(const f of [path.join(profile,'User'),extensions,demo])fs.mkdirSync(f,{recursive:true})
fs.writeFileSync(path.join(profile,'User/settings.json'),JSON.stringify({
    'qimo.executable':exe,'qimo.englishDiagnostics':english,'telemetry.telemetryLevel':'off','extensions.autoUpdate':false,
    'extensions.autoCheckUpdates':false,'update.mode':'none','workbench.startupEditor':'none',
    'git.enabled':false,'chat.disableAIFeatures':true
}))
fs.copyFileSync(path.resolve('docs/借期.qm'),path.join(demo,'借期.qm'))
fs.writeFileSync(path.join(demo,'断点.qm'),'函数 翻倍（数：整数） → 整数 {\n    返回 数 + 数\n}\n接 输入 = 输入行（） 否则 错 { 终止（错） }\n令 各 = [7，8]\n输出（输入，翻倍（各[0]））\n输出（翻倍（各[1]））\n')
fs.writeFileSync(path.join(demo,'计数.qm'),'函数 数量（） → 整数 { 返回 7 }\n')
fs.writeFileSync(path.join(demo,'盘点.qm'),'引入 “计数.qm” 为 库\n函数 盘点（） → 整数 { 返回 库.数量（） }\n')
const native=JSON.parse(execFileSync(exe,['版本','--json'],{windowsHide:true})).schema==='qimo/version/1'
// The test instance opens only the fixtures above, with its own empty
// extension and profile directories. Never use this flag for the user's editor.
const args=['--new-window','--disable-workspace-trust','--disable-updates','--disable-extensions','--skip-release-notes','--skip-welcome',
    '--user-data-dir='+profile,'--extensions-dir='+extensions,
    '--extensionDevelopmentPath='+dev,'--extensionTestsPath='+path.resolve(__dirname,'../编辑器/VSCode/test.cjs'),demo]
const env={...process.env,QIMO_VSCODE_TEST:root,QIMO_VSCODE_EN:english?'1':'0',QIMO_VSCODE_DEBUG:native?'1':'0'}
delete env.ELECTRON_RUN_AS_NODE
delete env.VSCODE_IPC_HOOK_CLI
const child=spawn(bin,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
let log=''
for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{log=(log+d.toString()).slice(-4096)})
const abort=setTimeout(()=>{child.kill()},90000)
child.on('error',e=>{log+=String(e)})
child.on('close',code=>{
    clearTimeout(abort)
    const data=fs.existsSync(record)?fs.readFileSync(record,'utf8'):''
    try{
        console.log(data)
        if(!data.endsWith('PASS\n')||code!==0)console.error(log.split(root).join('<test>'))
        assert.equal(code,0)
        assert.ok(data.endsWith('PASS\n'))
    }finally{
        fs.rmSync(root,{force:true,recursive:true,maxRetries:6,retryDelay:300})
    }
})
