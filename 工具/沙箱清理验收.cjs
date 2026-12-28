// Windows 原生版。只终止本脚本启动的宿主，只确认它新登记的单张票，从不枚举系统容器目录。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawn,spawnSync} = require('node:child_process')
const {setTimeout:delay} = require('node:timers/promises')
const tool = path.resolve(process.argv[2] || 'qimo.exe')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-cleanup 隔离-'))
const wait = path.join(dir,'等待输入.qm'), pause = path.join(dir,'等待超时.qm')
const options = {windowsHide:true,encoding:'utf8',timeout:30000}
function run(args,expected=0) {
    const r = spawnSync(tool,args,options)
    if (r.error) throw r.error
    const log = r.stdout+r.stderr
    assert.equal(r.status,expected,log.slice(0,500))
    return log
}
function preview() {
    const log = run(['清理沙箱'])
    assert.match(log,/只读预览/)
    const rows = [...log.matchAll(/^票号 ([0-9A-F]{32}) (活动中|可清理|状态未知) 宿主 (\d+) 子进程 (\d+) 配置 (Qimo\.Box\.[0-9A-F]{32})\r?$/gm)]
        .map(([,id,state,host,child,profile])=>({id,state,host:Number(host),child:Number(child),profile}))
    if (!rows.length) assert.match(log,/没有可验证的沙箱登记/)
    return rows
}
function reject(...args) {
    assert.match(run(['清理沙箱',...args],1),/\[E(?:001|305)\]/)
}
function start(args) {
    const child = spawn(tool,args,{windowsHide:true})
    let log = '', done = false
    const exit = new Promise((resolve,reject)=>{
        child.stdout.on('data',s=>{log+=s.toString('utf8')})
        child.stderr.on('data',s=>{log+=s.toString('utf8')})
        child.stdin.on('error',err=>{if (err.code!=='EPIPE') reject(err)})
        child.once('error',reject)
        child.once('close',(code,signal)=>{done=true;resolve({code,signal,log})})
    })
    return {child,exit,done:()=>done}
}
async function waitRow(find,proc) {
    const until = Date.now()+20000
    while (Date.now()<until) {
        const found = preview().find(find)
        if (found) return found
        if (proc?.done()) throw Error('没有等到登记 '+(await proc.exit).log.slice(0,200))
        await delay(80)
    }
    throw Error('等候沙箱登记状态超时')
}
const same = (a,b)=>a.id===b.id && a.host===b.host && a.child===b.child && a.profile===b.profile
const folder = row=>path.join(process.env.LOCALAPPDATA,'Packages',row.profile)
async function ownBox(args,check) {
    const before = new Set(preview().map(row=>row.id))
    const proc = start(args)
    let own
    try {
        own = await waitRow(row=>row.host===proc.child.pid && !before.has(row.id) && row.state==='活动中',proc)
        assert.ok(fs.existsSync(folder(own)))
        await check(proc,own)
        assert.ok(!preview().some(row=>row.id===own.id))
        assert.ok(!fs.existsSync(folder(own)))
        reject('--确认',own.id)
    } finally {
        if (!proc.done()) proc.child.stdin.end('结束\n')
        await proc.exit
        // 断言中断时同样只允许处理先前核对过的那个 PID、新票号和配置名。
        if (own && preview().some(row=>same(row,own) && row.state==='可清理'))
            run(['清理沙箱','--确认',own.id])
    }
}
// 只为本次新建、已退出的这一份配置做反例。先核对密封记录的 PID、票号和名称，再暂时更改并复原。
// 由 Windows PowerShell 使用当前账户的 DPAPI，秘密与密封内容不进入命令行、输出或文件。
function invalidTickets(row) {
    const code = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Qimo\SandboxTicketsV1',$true)
$id=$env:TEST_RECEIPT
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$binary=[Microsoft.Win32.RegistryValueKind]::Binary
$raw=$key.GetValue($id)
$plain=[Security.Cryptography.ProtectedData]::Unprotect($raw,$null,$scope)
if ($plain.Length -ne 96 -or [Text.Encoding]::ASCII.GetString($plain,0,8) -cne 'QIMOSBX1' -or
    [BitConverter]::ToInt64($plain,64) -ne [int64]$env:TEST_HOST -or [BitConverter]::ToInt64($plain,80) -ne [int64]$env:TEST_CHILD) {
    throw 'Wrong sandbox instance'
}
$sha=[Security.Cryptography.SHA256]::Create()
$hex=[BitConverter]::ToString($sha.ComputeHash($plain,8,32)).Replace('-','')
$sha.Dispose()
if ($hex -cne ($env:TEST_PROFILE.Substring(9)+$id)) {throw 'Ticket identity mismatch'}
function Assert-QimoTicketRejected([string]$receipt) {
    $p=[Diagnostics.ProcessStartInfo]::new()
    $p.FileName=$env:TEST_TOOL
    $p.Arguments='清理沙箱 --确认 '+$receipt
    $p.UseShellExecute=$false
    $p.CreateNoWindow=$true
    $p.RedirectStandardOutput=$true
    $p.RedirectStandardError=$true
    $p.StandardErrorEncoding=[Text.Encoding]::UTF8
    $proc=[Diagnostics.Process]::Start($p)
    try {
        if (-not $proc.WaitForExit(15000)) {throw 'Timeout'}
        if ($proc.ExitCode -ne 1 -or -not $proc.StandardError.ReadToEnd().Contains('[E305]')) {throw 'Expected E305'}
        if (-not (Test-Path -LiteralPath $env:TEST_DIRECTORY)) {throw 'Profile disappeared'}
    } finally {$proc.Dispose()}
}
try {
    $copy=[guid]::NewGuid().ToString('N').ToUpperInvariant()
    if ($null -ne $key.GetValue($copy)) {throw 'Test key occupied'}
    try {
        $key.SetValue($copy,$raw,$binary)
        Assert-QimoTicketRejected $copy
    } finally {
        if ([Convert]::ToBase64String($key.GetValue($copy)) -ceq [Convert]::ToBase64String($raw)) {$key.DeleteValue($copy)}
    }
    $damaged=$raw.Clone()
    $damaged[0]=$damaged[0] -bxor 1
    $key.SetValue($id,$damaged,$binary)
    Assert-QimoTicketRejected $id
    foreach ($case in 'directory','unknown','reused','active') {
        $v=$plain.Clone()
        if ($case -eq 'directory') {$v[48]=$v[48] -bxor 1}
        if ($case -eq 'unknown') {[Array]::Clear($v,80,8)}
        if ($case -eq 'reused' -or $case -eq 'active') {[BitConverter]::GetBytes([int64]$PID).CopyTo($v,80)}
        if ($case -eq 'active') {
            $stamp=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToFileTimeUtc()
            [BitConverter]::GetBytes([int64]$stamp).CopyTo($v,88)
        }
        $sealed=[Security.Cryptography.ProtectedData]::Protect($v,$null,$scope)
        $key.SetValue($id,$sealed,$binary)
        Assert-QimoTicketRejected $id
    }
} finally {
    $key.SetValue($id,$raw,$binary)
    $key.Dispose()
}
`
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
    const env = {...process.env,TEST_TOOL:tool,TEST_RECEIPT:row.id,TEST_HOST:String(row.host),TEST_CHILD:String(row.child),
        TEST_PROFILE:row.profile,TEST_DIRECTORY:folder(row)}
    const r = spawnSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],
        {...options,env,timeout:110000})
    if (r.error) throw r.error
    assert.equal(r.status,0,(r.stderr+r.stdout).slice(0,800))
}
async function test() {
    fs.writeFileSync(wait,'权限（终端）\n接 行 = 输入行（） 否则 错 { 终止（错） }\n输出（行）\n')
    fs.writeFileSync(pause,'权限（时钟）\n暂停（12000）\n')
    const direct = path.join(dir,'直接调用.qm')
    fs.writeFileSync(direct,'接 表 = 沙箱票据（“”，假） 否则 错 { 终止（错） }\n')
    assert.match(run(['检查',direct],1),/\[E305\]/)
    preview()
    reject('--确认')
    reject('--确认','*')
    reject('--确认','Qimo.Box.*')
    reject('--确认','../')
    reject('--全部')
    console.log('通过  默认只读预览，普通应用、空参数、通配符和路径均不能清理')

    await ownBox(['运行',wait],async (proc,row)=>{
        reject('--确认',row.id)
        reject('--确认',row.profile)
        reject('--确认',row.id,row.id)
        reject(row.id)
        assert.ok(preview().some(item=>same(item,row) && item.state==='活动中'))
        proc.child.stdin.end('保留输入\n')
        const r = await proc.exit
        assert.equal(r.code,0,r.log)
        assert.equal(r.log.trim(),'保留输入')
    })
    await ownBox(['沙箱',pause,'--超时','2200'],async proc=>{
        const r = await proc.exit
        assert.equal(r.code,1,r.log)
        assert.match(r.log,/超时/)
    })
    console.log('通过  拒绝活动票，正常退出与超时均回收配置并注销票据')

    await ownBox(['运行',wait],async (proc,row)=>{
        assert.ok(proc.child.kill())
        await proc.exit
        const available = item=>same(item,row) && item.state==='可清理'
        await waitRow(available)
        invalidTickets(row)
        assert.ok(preview().some(available))
        assert.ok(fs.existsSync(folder(row)))
        const attempts = await Promise.all([1,2].map(()=>start(['清理沙箱','--确认',row.id]).exit))
        assert.deepEqual(attempts.map(r=>r.code).sort(),[0,1])
        assert.ok(attempts.some(r=>r.log.includes('已清理票号 '+row.id)))
        assert.ok(attempts.some(r=>r.log.includes('[E305]')))
    })
    console.log('通过  异常退出、错配与伪造登记、目录变更、未知或活动进程、并发确认和重复确认')
}
test().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
})
