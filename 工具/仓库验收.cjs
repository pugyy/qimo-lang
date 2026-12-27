// 用同一份签名、源码和回环服务验证桌面、随行版的包协议。测试不用任何私钥。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const [tool, report] = process.argv.slice(2)
assert(tool, '用法 node 工具/仓库验收.cjs 工具路径 [新报告.json]')
const repo = path.resolve('packages')
const file = name => path.join(repo, name)
const pub = file('qimo.qpub')
const trust = ['--公钥', pub]
const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const index = JSON.parse(fs.readFileSync(file('index.json')))
const archive = index.Packages.find(p => p.Name === '计词' && p.Version === '1.0.1').BlobSHA + '.qmp'
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-packages-'))
const tmp = (...args) => path.join(scratch, ...args)
const calls = []
const server = http.createServer((req, res) => {
    const [,mode,name,...rest] = req.url.split('/')
    if (req.method !== 'GET' || rest.length || !/^(?:index\.(?:json|qsig)|[a-f0-9]{64}\.qmp)$/.test(name) || !fs.existsSync(file(name))) {
        return res.writeHead(404).end()
    }
    calls.push(mode + '/' + name)
    if (mode === 'redirect') return res.writeHead(302, {Location:'/follow/'+name}).end()
    const times=calls.filter(v=>v===mode+'/'+name).length
    if (mode === 'busy' && name==='index.json' && times < 3) return res.writeHead(times===1?502:503).end()
    if (mode === 'unavailable') return res.writeHead(504).end()
    if (mode === 'later') return res.writeHead(503, {'Retry-After':'60'}).end()
    if (mode === 'forbidden') return res.writeHead(403).end()
    const raw = fs.readFileSync(file(name))
    const change = mode === 'rotate' && name === 'index.json' && calls.filter(v=>v==='rotate/index.json').length>1 || mode === 'index' && name === 'index.json' || mode === 'bad' && name === archive || mode === 'sig' && name === 'index.qsig'
    res.writeHead(200, {'Content-Type':'application/json'})
    res.end(change ? Buffer.concat([raw, Buffer.from(' ')]) : raw)
})
let count = 0
function check(deny, ...args) {
    return new Promise((resolve, reject) => {
        const child = spawn(path.resolve(tool), args, {windowsHide:true, timeout:115000, env:{...process.env, NO_PROXY:'127.0.0.1', no_proxy:'127.0.0.1'}})
        let text = ''
        child.stdin.end()
        for (const stream of [child.stdout,child.stderr]) {
            stream.setEncoding('utf8')
            stream.on('data', b => { text += b })
        }
        child.on('error', reject)
        child.on('close', (status, signal) => {
            if (signal || (deny ? !(status > 0 && text.includes('E401')) : status !== 0)) {
                reject(new Error(args.join(' ') + ' (' + status + ', ' + signal + ')\n' + text))
                return
            }
            ++count
            resolve(text.trim().replaceAll('\r',''))
        })
    })
}
const q = (...a) => check(false,...a)
const fail = (...a) => check(true,...a)
function project(name) {
    const dir = tmp(name)
    fs.mkdirSync(dir)
    fs.writeFileSync(tmp(name,'契墨.json'),'{"入口":"主程序.qm"}\n')
    fs.writeFileSync(tmp(name,'主程序.qm'),'引入 “@计词” 为 词库\n输出（词库.统计（“契墨中文编程”））\n')
    return dir
}
async function run() {
    server.listen(0,'127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    const remote = url+'/signed'
    const listing = await q('逛包',repo,'流式JSON',...trust)
    assert.match(listing,/流式JSON@1\.0\.1/)
    const pin = sha(file('index.json'))
    assert.equal(await q('逛包',remote,'流式JSON',...trust,'--索引摘要',pin),listing)
    assert.equal(await q('逛包',url+'/busy','流式JSON',...trust,'--索引摘要',pin),listing)
    assert.equal(calls.filter(v=>v==='busy/index.json').length,3)
    for(const [mode,n] of [['unavailable',3],['later',1],['forbidden',1]]){
        await fail('逛包',url+'/'+mode,...trust,'--索引摘要',pin)
        assert.equal(calls.filter(v=>v===mode+'/index.json').length,n,mode)
    }
    await fail('逛包',remote,'--索引摘要','0'.repeat(64),...trust)
    assert.equal(await q('逛包',remote,'流式JSON',...trust,'--索引摘要',pin.toUpperCase()),listing)
    const tests = (await q('验库',repo,...trust)).split('\n').filter(line => line.startsWith('验测通过 '))
    assert.equal(tests.length,index.Packages.length-index.撤回.length)
    for(const {Name,Version,SourceSHA} of index.Packages){
        if(!index.撤回.includes(Name+'@'+Version))assert(tests.includes('验测通过 '+Name+'@'+Version+' '+SourceSHA))
    }
    const n = calls.length
    await fail('逛包',remote)
    assert.equal(calls.length,n,'无公钥仍发出请求')
    for(const bad of ['redirect','index','sig'])await fail('逛包',url+'/'+bad,...trust,'--索引摘要',pin)
    assert.equal(calls.filter(v=>v==='sig/index.qsig').length,1)
    assert.equal(calls.filter(v=>v==='index/index.json').length,1)
    assert(!calls.some(s=>s.startsWith('follow/')),'跟随了重定向')
    const fake = tmp('改动.qpub')
    const key = JSON.parse(fs.readFileSync(pub))
    key.数据 = key.数据.slice(0,-1)+(key.数据.endsWith('0')?'1':'0')
    fs.writeFileSync(fake,JSON.stringify(key)+'\n')
    await fail('逛包',repo,'--公钥',fake)
    const dir = project('单入口')
    const requests = ['流式JSON@^1.0.0','计词@1.0.1']
    await fail('取包',dir,repo,'计词@1.0.1','计词@~1.0.0',...trust)
    await fail('取包',dir,url+'/bad',...requests,...trust,'--索引摘要',pin)
    assert.deepEqual(fs.readdirSync(dir).sort(),['主程序.qm','契墨.json'].sort())
    await fail('取包',dir,url+'/rotate',...requests,...trust,'--索引摘要',pin)
    await fail('取包',dir,remote,...requests,...trust,'--索引摘要','0'.repeat(64))
    assert(!fs.existsSync(tmp('单入口','包')))
    await q('取包',dir,remote,...requests,...trust,'--索引摘要',pin)
    const graph = tmp('单入口','包','依赖.lock')
    const lock = tmp('单入口','契墨.lock')
    const g = JSON.parse(fs.readFileSync(graph))
    assert.equal(g.Packages.流式JSON.Version,'1.0.1')
    assert.equal(Object.keys(g.Packages).length,2)
    await fail('取包',dir,repo,...requests,...trust)
    await fail('核包',dir)
    const chosen = JSON.parse(await q('锁定',dir,'--json'))
    assert.equal(chosen.schema,'qimo/packages/1')
    assert.deepEqual(chosen.packages,{计词:g.Packages.计词.SourceSHA})
    assert.equal(chosen.lockSHA256,sha(lock))
    assert.equal(chosen.graphSHA256,sha(graph))
    assert.deepEqual(JSON.parse(await q('锁定',dir,'--json')),chosen)
    const verified = {...chosen,action:'核包'}
    assert.deepEqual(JSON.parse(await q('核包',dir,'--json')),verified)
    assert.equal(await q('运行',dir),'2')
    const second = project('重装')
    fs.copyFileSync(lock,tmp('重装','契墨.lock'))
    const altered = tmp('改动.lock')
    fs.writeFileSync(altered,fs.readFileSync(graph,'utf8')+'\n')
    await fail('复装',second,repo,altered,...trust)
    const withdrawn = tmp('撤回')
    fs.mkdirSync(withdrawn)
    fs.writeFileSync(tmp('撤回','index.json'),JSON.stringify({...index,撤回:[...index.撤回,'流式JSON@1.0.1']}))
    for(const m of Object.values(g.Packages))fs.copyFileSync(file(m.BlobSHA+'.qmp'),tmp('撤回',m.BlobSHA+'.qmp'))
    await fail('复装',second,withdrawn,graph)
    assert(!fs.existsSync(tmp('重装','包')))
    await q('复装',second,repo,graph,...trust)
    assert.deepEqual(JSON.parse(await q('核包',second,'--json')),verified)
    assert.equal(await q('运行',second),'2')
    const unused = project('尚无引入')
    fs.writeFileSync(tmp('尚无引入','主程序.qm'),'输出（1）\n')
    await q('复装',unused,repo,graph,...trust)
    await fail('检查',unused)
    const empty = JSON.parse(await q('锁定',unused,'--json'))
    assert.deepEqual(empty.packages,{})
    assert.equal(empty.graphSHA256,chosen.graphSHA256)
    await q('核包',unused)
    assert.equal(await q('运行',unused),'1')
    const hashes = {}
    for(const name of fs.readdirSync(tmp('单入口','包')).sort()){
        hashes[name]=sha(tmp('单入口','包',name))
        assert.equal(sha(tmp('重装','包',name)),hashes[name])
    }
    fs.appendFileSync(tmp('重装','包','流式JSON.qm'),'\n')
    await fail('核包',second)
    await fail('锁定',second)
    assert.equal(sha(tmp('重装','契墨.lock')),chosen.lockSHA256)
    fs.writeFileSync(tmp('单入口','主程序.qm'),'输出（1）\n')
    const d = JSON.parse(await fail('核包',dir,'--json'))
    assert.equal(d.diagnostics[0].code,'E401')
    fs.writeFileSync(tmp('单入口','主程序.qm'),'引入 “@计词”\n输出（1）\n')
    fs.appendFileSync(tmp('单入口','包','计词.qm'),'\n')
    await fail('检查',dir)
    await fail('核包',dir)
    const proof={schema:'qimo/registry/1',indexSHA256:sha(file('index.json')),publicSHA256:sha(pub),tests,chosen,hashes,count}
    if(report)fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'})
    console.log('仓库验收通过',count,'次命令，',tests.length,'个有效版本，项目锁',chosen.lockSHA256)
}
run().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{
    server.close()
    server.closeAllConnections()
    fs.rmSync(scratch,{recursive:true,force:true,maxRetries:3})
})
