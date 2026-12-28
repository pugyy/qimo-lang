// 同一 Windows 用户配置下，原生与随行工具互为发布者和读者。
// 全程使用临时仓、临时密钥和本次随机口令，既不访问正式仓也不复用历史。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {randomBytes, createHash} = require('node:crypto')
const {spawnSync} = require('node:child_process')

const [nativePath, portablePath, report] = process.argv.slice(2)
assert(nativePath && portablePath && process.argv.length <= 5,
    '用法 node 工具/仓库互通.cjs 原生.exe 随行.exe [新报告.json]')
assert.equal(process.platform, 'win32', '此项需要 Windows 原生工具')
const native = path.resolve(nativePath), portable = path.resolve(portablePath)
assert.notEqual(native, portable)
const hash = data => createHash('sha256').update(data).digest('hex')
const password = randomBytes(32).toString('base64') + '\n'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-interchange-'))
const tmp = (...parts) => path.join(root, ...parts)
const env = {...process.env, LOCALAPPDATA:root, APPDATA:root, HOME:root, XDG_CONFIG_HOME:root,
    TMP:root, TEMP:root, TMPDIR:root}
let count = 0

function run(tool, args, expectedError) {
    const prompt = tool === portable && ['密钥','签库'].includes(args[0])
    const r = spawnSync(tool, prompt ? [...args,'--口令输入'] : args, {
        cwd:root, env, encoding:'utf8', input:prompt ? password : '', windowsHide:true,
        timeout:115000, maxBuffer:4<<20
    })
    if (r.error) throw r.error
    const log = (r.stdout + r.stderr).trim()
    const context = path.basename(tool) + ' ' + args.join(' ') + '\n' + log
    assert.equal(r.signal, null, context)
    if (expectedError) {
        assert(r.status > 0, context)
        assert.match(log, expectedError, context)
    } else {
        assert.equal(r.status, 0, context)
    }
    count++
    return r.stdout.trim()
}

function project(name) {
    const dir = tmp(name)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir,'契墨.json'), '{"入口":"主程序.qm"}\n')
    fs.writeFileSync(path.join(dir,'主程序.qm'), '引入 “@联调库” 为 库\n输出（库.联调值（））\n')
    return dir
}

const repo = tmp('联调仓')
const index = path.join(repo,'index.json')
const sig = path.join(repo,'index.qsig')
const trust = ['--公钥',tmp('甲.qpub')]
function snapshot(revision) {
    const bytes = fs.readFileSync(index)
    const record = JSON.parse(bytes)
    assert.equal(record.Format, 3)
    assert.equal(record.revision, revision)
    assert.equal(record.root, JSON.parse(fs.readFileSync(trust[1])).数据)
    assert.deepEqual(record.rotations.map(r => r.revision), revision === 1 ? [2] : [2,3])
    return {bytes, signature:fs.readFileSync(sig), digest:hash(bytes)}
}

function rejectRollback(reader, old, current) {
    fs.writeFileSync(index, old.bytes)
    fs.writeFileSync(sig, old.signature)
    try {
        run(reader, ['逛包',repo,...trust,'--索引摘要',old.digest], /拒绝回滚/)
    } finally {
        fs.writeFileSync(index, current.bytes)
        fs.writeFileSync(sig, current.signature)
    }
}

// 两个实现接力使用同一项目，核对落盘字节以及拒绝覆盖时的旧文件。
function localExchange() {
    const read=(dir,file)=>fs.readFileSync(path.join(dir,file))
    const sides=[native,portable].map((tool,i)=>{
        const dir=tmp('宿主'+i)
        fs.mkdirSync(dir)
        for(const kind of ['规则','判表','命令行','窗口','原生窗口']) {
            const project=path.join(dir,kind+' 𠮷')
            run(tool,['新建',project,kind])
            run(tool,['新建',project,'判表'],/E002/)
        }
        const pack=path.join(dir,'联调.qmp')
        const src=path.join(dir,'联调.qm')
        fs.writeFileSync(src,'函数 叁（） → 整数 { 返回 3 }\n')
        run(tool,['制包',src,'1.0.0',pack])
        run(tool,['制包',src,'2.0.0',pack],/E401|E002/)
        return {tool,dir,pack}
    })
    function equalTree(sub) {
        const [a,b]=sides.map(s=>path.join(s.dir,sub))
        const files=fs.readdirSync(a).sort()
        assert.deepEqual(files,fs.readdirSync(b).sort())
        for(const f of files) {
            if(fs.statSync(path.join(a,f)).isDirectory())equalTree(path.join(sub,f))
            else assert.deepEqual(read(a,f),read(b,f),sub+'/'+f)
        }
    }
    equalTree('')
    for(const [i,{tool,dir}] of sides.entries()) {
        const peer=sides[1-i]
        const proj=path.join(dir,'命令行 𠮷')
        run(tool,['装包',proj,peer.pack])
        run(peer.tool,['装包',proj,peer.pack],/E401|E002/)
        assert.match(run(peer.tool,['列包',proj]),/联调\.qm +1\.0\.0 +[a-f0-9]{64}/)
        fs.writeFileSync(path.join(proj,'主程序.qm'),'引入 “@联调” 为 库\n输出（库.叁（））\n')
        run(peer.tool,['锁定',proj])
        run(tool,['核包',proj])
        assert.equal(run(tool,['运行',proj]),'3')
    }
    equalTree('命令行 𠮷')
    console.log('通过  五种项目写法和单包字节相同，双向安装、列包、锁定、核包和拒绝覆盖')
}

try {
    assert.equal(JSON.parse(run(native,['版本','--json'])).schema, 'qimo/version/1')
    assert.equal(JSON.parse(run(portable,['版本','--json'])).schema, 'qimo/portable/1')
    localExchange()
    run(native, ['密钥',tmp('甲')])
    run(portable, ['密钥',tmp('乙')])
    run(native, ['密钥',tmp('丙')])
    const src = tmp('联调库.qm')
    fs.writeFileSync(src, '函数 联调值（） → 整数 { 返回 42 }\n测试 “单文件” { 断言 联调值（） == 42 }\n')
    run(native, ['入库',src,'1.0.0',repo,'测试许可','--验测'])
    const preview = '1.0.1-rc.1+001', newer = '1.0.1-rc.10+002'
    run(native, ['入库',src,preview,repo,'测试许可'])
    run(native, ['入库',src,newer,repo,'测试许可'])
    run(native, ['弃用',repo,'联调库@'+preview,'请使用较新的候选版'])
    run(native, ['签库',repo,tmp('甲.qkey'),'--交接',tmp('乙.qpub'),'--验测'])
    const first = snapshot(1)
    run(portable, ['验库',repo,...trust])
    assert.equal(JSON.parse(first.bytes).弃用['联调库@'+preview],'请使用较新的候选版')
    const trial = project('预发布'), restored = project('复装预发布')
    const prereleaseGraph = path.join(trial,'包','依赖.lock')
    assert(run(portable,['加包',trial,repo,'联调库@'+preview,...trust]).includes('已弃用 联调库@'+preview))
    run(native,['锁定',trial])
    run(portable,['核包',trial])
    assert.equal(JSON.parse(fs.readFileSync(prereleaseGraph)).Packages.联调库.Version,preview)
    run(native,['升包',trial,repo,'联调库@^1.0.1-rc.1',...trust])
    run(portable,['锁定',trial])
    const locked = fs.readFileSync(prereleaseGraph)
    assert.equal(JSON.parse(locked).Packages.联调库.Version,newer)
    fs.copyFileSync(path.join(trial,'契墨.lock'),path.join(restored,'契墨.lock'))

    const main = project('首次安装'), clone = project('还原项目')
    const graph = path.join(main,'包','依赖.lock')
    const lock = path.join(main,'契墨.lock')
    run(portable, ['取包',main,repo,'联调库@1.0.0',...trust])
    run(native, ['锁定',main])
    run(portable, ['核包',main])
    assert.equal(run(native,['运行',main]), '42')
    const oldLock = fs.readFileSync(lock)
    const oldGraph = fs.readFileSync(graph)
    fs.writeFileSync(path.join(clone,'契墨.lock'), oldLock)
    run(native, ['复装',clone,repo,graph,...trust])
    assert.deepEqual(fs.readFileSync(path.join(clone,'包','依赖.lock')), oldGraph)
    assert.equal(run(portable,['运行',clone]), '42')

    // 随行工具接任，用同名多文件包发布修订，再将下一修订交还原生工具。
    const members = tmp('多件源码')
    fs.mkdirSync(members)
    fs.writeFileSync(path.join(members,'包.json'), '{"Name":"联调库","Files":["内部.qm","接口.qm"]}\n')
    fs.writeFileSync(path.join(members,'内部.qm'), '私有 函数 内部值（） → 整数 { 返回 43 }\n')
    fs.writeFileSync(path.join(members,'接口.qm'),
        '函数 联调值（） → 整数 { 返回 内部值（） }\n测试 “多文件” { 断言 联调值（） == 43 }\n')
    run(portable, ['入库',members,'1.0.1',repo,'测试许可','--验测'])
    run(portable, ['弃用',repo,'联调库@'+newer,'已发布 1.0.1'])
    run(portable, ['撤回',repo,'联调库@1.0.0'])
    run(portable, ['签库',repo,tmp('乙.qkey'),'--交接',tmp('丙.qpub'),'--验测'])
    const second = snapshot(2)
    run(portable, ['验库',repo,...trust])
    rejectRollback(native, first, second)
    assert(run(native,['复装',restored,repo,prereleaseGraph,...trust]).includes('已弃用 联调库@'+newer+' 已发布 1.0.1'))
    assert.deepEqual(fs.readFileSync(path.join(restored,'包','依赖.lock')),locked)
    run(portable,['核包',restored])
    run(portable,['升包',trial,repo,'联调库@^1.0.1-rc.1',...trust])
    run(native,['锁定',trial])
    assert.equal(JSON.parse(fs.readFileSync(prereleaseGraph)).Packages.联调库.Version,'1.0.1')
    assert.equal(run(native,['运行',trial]),'43')
    run(native, ['验库',repo,...trust])
    const clean = project('拒绝撤回')
    run(native, ['复装',clean,repo,graph,...trust], /已撤回/)
    assert(!fs.existsSync(path.join(clean,'包')))
    run(native, ['升包',main,repo,'联调库@^1.0.0',...trust])
    assert.deepEqual(fs.readFileSync(lock), oldLock)
    run(portable, ['核包',main], /E401/)
    run(portable, ['锁定',main])
    run(native, ['核包',main])
    assert.equal(run(native, ['运行',main]), '43')

    run(native, ['签库',repo,tmp('丙.qkey'),'--验测'])
    const third = snapshot(3)
    run(native, ['验库',repo,...trust])
    rejectRollback(portable, second, third)
    run(portable, ['验库',repo,...trust])
    assert.equal(run(portable, ['运行',main]), '43')
    const dir = tmp('Qimo','index-trust')
    const files = fs.readdirSync(dir)
    assert.equal(files.length, 1, '原生与随行必须共用唯一一份历史')
    const mark = JSON.parse(fs.readFileSync(path.join(dir,files[0])))
    assert.equal(mark.revision, 3)
    assert.equal(mark.digest, third.digest)
    assert.equal(mark.rotations.length, 2)
    const proof = {schema:'qimo/registry-exchange/1', count, revision:mark.revision,
        rotations:mark.rotations.length, initialGraphSHA256:hash(oldGraph), previewGraphSHA256:hash(locked),
        graphSHA256:hash(fs.readFileSync(graph)), lockSHA256:hash(fs.readFileSync(lock))}
    assert.notEqual(proof.initialGraphSHA256, proof.graphSHA256)
    if (report) fs.writeFileSync(report, JSON.stringify(proof,null,2) + '\n', {flag:'wx'})
    console.log('原生与随行仓库互通通过，',count,'次命令，3 次签发、2 次交接，双向拒绝回滚')
} finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3})
}
