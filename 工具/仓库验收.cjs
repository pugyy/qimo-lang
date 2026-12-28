// 用同一份签名、源码和回环服务验证桌面、随行版的包协议。签发用临时测试密钥。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const {createHash, generateKeyPairSync, randomBytes, sign, verify} = require('node:crypto')
const assert = require('node:assert/strict')
const [tool, report] = process.argv.slice(2)
assert(tool, '用法 node 工具/仓库验收.cjs 工具路径 [新报告.json]')
const repo = path.resolve('packages')
const file = name => path.join(repo, name)
const pub = file('qimo.qpub')
const trust = ['--公钥', pub]
const digest = b => createHash('sha256').update(b).digest('hex')
const sha = f => digest(fs.readFileSync(f))
const index = JSON.parse(fs.readFileSync(file('index.json')))
const yanked = index.撤回 ?? []
const archive = index.Packages.find(p => p.Name === '计词' && p.Version === '1.0.1').BlobSHA + '.qmp'
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-packages-'))
const tmp = (...args) => path.join(scratch, ...args)
const env = {...process.env, NO_PROXY:'127.0.0.1', no_proxy:'127.0.0.1',
    LOCALAPPDATA:scratch,APPDATA:scratch,XDG_CONFIG_HOME:scratch,HOME:scratch,TMPDIR:scratch,TEMP:scratch,TMP:scratch}
const fixture = new Map()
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
    if (fixture.has(mode) && name.startsWith('index.')) {
        const snapshot = fixture.get(mode)
        res.writeHead(200, {'Content-Type':'application/json'})
        return res.end(snapshot[name])
    }
    const raw = fs.readFileSync(file(name))
    const change = mode === 'rotate' && name === 'index.json' && calls.filter(v=>v==='rotate/index.json').length>1 || mode === 'index' && name === 'index.json' || mode === 'bad' && name === archive || mode === 'sig' && name === 'index.qsig'
    res.writeHead(200, {'Content-Type':'application/json'})
    res.end(change ? Buffer.concat([raw, Buffer.from(' ')]) : raw)
})
let count = 0
function commandIn(profile, deny, input, ...args) {
    return new Promise((resolve, reject) => {
        const cwd = profile===env ? process.cwd() : scratch
        const child = spawn(path.resolve(tool), args, {windowsHide:true, timeout:115000, env:profile, cwd})
        let text = ''
        child.stdin.on('error',e=>{if (e.code!=='EPIPE') reject(e)})
        child.stdin.end(input)
        for (const stream of [child.stdout,child.stderr]) {
            stream.setEncoding('utf8')
            stream.on('data', b => { text += b })
        }
        child.on('error', reject)
        child.on('close', (status, signal) => {
            if (signal || (deny ? !(status > 0 && text.includes(deny)) : status !== 0)) {
                reject(new Error(args.join(' ') + ' (' + status + ', ' + signal + ')\n' + text))
                return
            }
            ++count
            resolve(text.trim().replaceAll('\r',''))
        })
    })
}
const command = (...a) => commandIn(env,...a)
const q = (...a) => command('',null,...a)
const fail = (...a) => command('E401',null,...a)
function project(name) {
    const dir = tmp(name)
    fs.mkdirSync(dir)
    fs.writeFileSync(tmp(name,'契墨.json'),'{"入口":"主程序.qm"}\n')
    fs.writeFileSync(tmp(name,'主程序.qm'),'引入 “@计词” 为 词库\n输出（词库.统计（“契墨中文编程”））\n')
    return dir
}
const wire = item => JSON.stringify(item)+'\n'
const onePackage = {Format:2,Packages:[index.Packages.find(m=>m.BlobSHA+'.qmp'===archive)],撤回:[]}
const hex = b => b.toString('hex').toUpperCase()
const prefix = 'QIMO-RECEIPT-P256-SHA256-v1\n'
function ephemeral(name) {
    const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
    const {x,y}=publicKey.export({format:'jwk'})
    const key='4543533120000000'+hex(Buffer.from(x,'base64url'))+hex(Buffer.from(y,'base64url'))
    const pub=tmp(name+'.qpub')
    fs.writeFileSync(pub,wire({格式:'qimo-p256-public/1',数据:key}))
    const stamp = body=>hex(sign('sha256',Buffer.from(prefix+body),{key:privateKey,dsaEncoding:'ieee-p1363'}))
    return {key,pub,stamp}
}
function snapshot(key,record,format=record.Format) {
    const body=typeof record==='string'?record:wire(record)
    const signature=key.stamp('qimo/index/'+format+'\n'+body)
    return {'index.json':body,'index.qsig':wire({格式:'qimo-p256-index/1',数据:signature})}
}
function historyPath(key) {
    const base = process.platform==='darwin'?tmp('Library','Application Support'):scratch
    return path.join(base,'Qimo','index-trust',digest('qimo/index-trust/1\nremote\n'+key.key)+'.json')
}
async function rejectedProfiles(view) {
    const profile = home => ({...env, LOCALAPPDATA:home, APPDATA:home, XDG_CONFIG_HOME:home, HOME:home})
    const relative = tmp('relative-profile')
    fs.mkdirSync(relative)
    await commandIn(profile(path.basename(relative)),'E401',null,...view)
    assert.deepEqual(fs.readdirSync(relative),[])
    for (const part of ['Qimo','index-trust']) {
        const home = tmp('profile-'+part)
        const base = process.platform==='darwin' ? path.join(home,'Library','Application Support') : home
        const parent = part==='Qimo' ? base : path.join(base,'Qimo')
        const target = tmp('redirect-'+part)
        fs.mkdirSync(parent,{recursive:true})
        fs.mkdirSync(target)
        fs.symlinkSync(target,path.join(parent,part),process.platform==='win32'?'junction':'dir')
        await commandIn(profile(home),'E401',null,...view)
        assert.deepEqual(fs.readdirSync(target),[],'不得向重定向目录写入索引历史')
    }
}
async function freshness(url) {
    const first=ephemeral('可信根'), next=ephemeral('下一任'), other=ephemeral('另一把')
    const now=Math.floor(Date.now()/1000)
    const v3={...onePackage,Format:3,revision:10,issuedAt:now-300,expiresAt:now+86400,rotations:[],root:first.key}
    const at=key=>['--公钥',key.pub]
    const view=['逛包',url+'/fresh',...at(first)]
    const viewAs=async (s,deny=false,withPin=false,args=view)=>{
        fixture.set('fresh',s)
        return (deny?fail:q)(...args,...(withPin?['--索引摘要',digest(s['index.json'])]:[]))
    }
    const history=historyPath(first)
    const old=snapshot(first,onePackage)
    await viewAs(old,true)
    assert(!fs.existsSync(history))
    await viewAs(old,false,true)
    await viewAs(snapshot(first,{...onePackage,撤回:['计词@1.0.1']}),false,true)
    await viewAs(old,true,true)
    const good=snapshot(first,v3)
    await viewAs(good)
    await rejectedProfiles(view)
    const initial=fs.readFileSync(history,'utf8')
    assert.equal(JSON.parse(initial).revision,10)
    assert.equal(JSON.parse(initial).digest,digest(good['index.json']))
    await viewAs(good,false,true)
    assert.equal(fs.readFileSync(history,'utf8'),initial)
    await viewAs(old,true,true)
    await viewAs(snapshot(first,{...v3,revision:9}),true,true)
    await viewAs(snapshot(first,{...v3,expiresAt:now+86401}),true)
    // Different URLs serving the same trust root must not reset its history.
    fixture.set('mirror',snapshot(first,{...v3,revision:9}))
    await fail('逛包',url+'/mirror',...at(first))
    const later={...v3,revision:20}
    for(const changes of [
        {revision:0},{revision:-1},{revision:1.5},{revision:2**53},{issuedAt:now+7200},
        {expiresAt:now-1},{expiresAt:now-300},{expiresAt:now+367*86400},
        {expiresAt:'123'},{issuedAt:null},{revision:undefined},{rotations:undefined},
        {弃用:{}},{弃用:{'不存在@1.0.0':'请迁移'}},{弃用:{'计词@1.0.1':'\n'}},
        {Format:4},{root:other.key},{root:undefined},{unknown:1},{撤回:['缺失@1.0.0']},{Packages:[...v3.Packages,...v3.Packages]}
    ])await viewAs(snapshot(first,{...later,...changes}),true,true)
    const m=v3.Packages[0]
    for(const changes of [
        ...['../越界','子\\成员','A:B','Aux','COM¹','lpt2','夹.点','坏?名','多@号','a\u0000b'].map(Name=>({Name})),
        ...['0.0','1.0.0.0','01.2.3','+1.2.3','1.-1.0','1.0.0-01','1.0.0+','1.0.0-rc.','1.0.0-rc_1',
            '1.0.0-测试','1.0.0-rc..2','1.0.0+build+2','1.0.0+001.','1.0.0-'+'a'.repeat(123),'1000000.0.0'].map(Version=>({Version})),
        {Minimum:'1.0.1'},{Minimum:'1.0.1-rc.1'},{Minimum:'1.0.0-rc.02'},{Requires:{坏库:'^^1.0.0'}},{Requires:{[m.Name]:'1.0.0'}}
    ])await viewAs(snapshot(first,{...later,Packages:[{...m,...changes}]}),true)
    await viewAs(snapshot(first,wire(later).replace('"revision":20','"revision":15,"revision":20'),3),true)
    await viewAs(snapshot(first,later,2),true)
    await viewAs(snapshot(other,later),true)
    const upper=snapshot(first,later)
    await viewAs({...upper,'index.qsig':upper['index.qsig'].replace(/"数据":"([^"]+)"/,(_,sig)=>'"数据":"'+sig.toLowerCase()+'"')},true)
    await viewAs(upper,true,false,[...view,'--索引摘要','0'.repeat(64)])
    assert.equal(fs.readFileSync(history,'utf8'),initial,'无效索引污染了历史')
    for(const broken of ['', '{', initial+' ', wire({...JSON.parse(initial),identity:'0'.repeat(64)})]){
        fs.writeFileSync(history,broken)
        await viewAs(good,true)
        assert.equal(fs.readFileSync(history,'utf8'),broken)
    }
    fs.writeFileSync(history,initial)
    const lock=history+'.qimo-lock'
    fs.writeFileSync(lock,'他人持有')
    await viewAs(upper,true)
    assert.equal(fs.readFileSync(history,'utf8'),initial)
    assert.equal(fs.readFileSync(lock,'utf8'),'他人持有')
    fs.unlinkSync(lock)

    const step=(owner,successor,revision)=>({revision,key:successor.key,
        signature:owner.stamp('qimo/index-key/1\n'+revision+'\n'+successor.key+'\n')})
    const handoff=step(first,next,12)
    const announcement={...v3,revision:11,rotations:[handoff]}
    await viewAs(snapshot(next,announcement),true)
    await viewAs(snapshot(first,announcement))
    const successor={...announcement,revision:12}
    await viewAs(snapshot(first,successor),true)
    await viewAs(snapshot(next,successor))
    await viewAs(snapshot(first,later),true)
    await viewAs(snapshot(other,{...later,rotations:[step(first,other,12)]}),true)
    await viewAs(snapshot(next,{...later,rotations:[{...handoff,signature:'F'.repeat(128)}]}),true)
    await viewAs(snapshot(first,{...later,rotations:[handoff,step(next,first,16)]}),true)
    await viewAs(snapshot(other,{...later,rotations:[handoff,step(next,other,13)]}),true)
    const skipped=snapshot(other,{...later,rotations:[handoff,step(next,other,16)]})
    await viewAs(skipped)
    await viewAs(snapshot(next,successor),true)
    assert.equal(JSON.parse(fs.readFileSync(history,'utf8')).revision,20)

    // Two different signed snapshots with one revision race on a clean state.
    const race=ephemeral('并发')
    const base={...v3,root:race.key}
    const contenders=[snapshot(race,base),snapshot(race,{...base,expiresAt:now+85000})]
    const results=await Promise.allSettled(contenders.map((s,i)=>{
        fixture.set('race'+i,s)
        return q('逛包',url+'/race'+i,...at(race))
    }))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(results))
    const winner=results.findIndex(r=>r.status==='fulfilled')
    assert.match(String(results[1-winner].reason),/E401/)
    assert.equal(JSON.parse(fs.readFileSync(historyPath(race),'utf8')).digest,digest(contenders[winner]['index.json']))
    await fail('逛包',url+'/race'+(1-winner),...at(race))
    await q('逛包',url+'/race'+winner,...at(race))

    const online=ephemeral('限期取包')
    const current={...v3,root:online.key}
    const address=url+'/current'
    fixture.set('current',snapshot(online,current))
    await q('验库',address,...at(online))
    const a=project('限期下载'),b=project('限期复装')
    await q('取包',a,address,'计词@1.0.1',...at(online))
    await q('复装',b,address,path.join(a,'包','依赖.lock'),...at(online))
    assert.equal(sha(path.join(a,'包','依赖.lock')),sha(path.join(b,'包','依赖.lock')))
    fixture.set('current',snapshot(online,{...current,revision:11,撤回:['计词@1.0.1']}))
    const c=project('限期撤回')
    await fail('取包',c,address,'计词@1.0.1',...at(online))
    fixture.set('current',snapshot(online,current))
    await fail('取包',c,address,'计词@1.0.1',...at(online))
    assert(!fs.existsSync(path.join(c,'包')))
}
async function signing() {
    const portable=JSON.parse(await q('版本','--json')).schema==='qimo/portable/1'
    const pass=randomBytes(32).toString('base64')+'\n'
    const withSecret=(code,...args)=>command(code,portable?pass:null,...args,...(portable?['--口令输入']:[]))
    const root=tmp('本地签发')
    fs.mkdirSync(root)
    const pub1=tmp('首期.qpub'), pub2=tmp('续期.qpub')
    const one=tmp('首期.qkey'),two=tmp('续期.qkey')
    const idx=path.join(root,'index.json'),sig=path.join(root,'index.qsig')
    const artifact=path.join(root,archive)
    fs.copyFileSync(file(archive),artifact)
    fs.writeFileSync(idx,wire(onePackage))
    await withSecret('','密钥',tmp('首期'))
    await withSecret('','密钥',tmp('续期'))
    const privateRecord=JSON.parse(fs.readFileSync(one,'utf8'))
    assert.equal(privateRecord.格式,portable?'qimo-p256-argon2id-aesgcm/1':'qimo-p256-dpapi/1')
    const original=sha(idx)
    await withSecret('E001','签库',root,one,'--有效天数','367')
    await withSecret('E401','签库',root,one,'--交接',pub1)
    fs.appendFileSync(artifact,' ')
    await withSecret('E401','签库',root,one)
    fs.copyFileSync(file(archive),artifact)
    assert.equal(sha(idx),original)
    assert(!fs.existsSync(sig))
    await withSecret('','签库',root,one,'--有效天数','7','--交接',pub2,'--验测')
    const a=JSON.parse(fs.readFileSync(idx))
    assert.equal(a.Format,3)
    assert.equal(a.revision,1)
    assert.equal(a.root,JSON.parse(fs.readFileSync(pub1)).数据)
    assert.equal(a.expiresAt-a.issuedAt,7*86400)
    assert.equal(a.rotations[0].revision,2)
    assert.equal(a.rotations[0].key,JSON.parse(fs.readFileSync(pub2)).数据)
    await q('逛包',root,'--公钥',pub1)
    const before=[sha(idx),sha(sig)]
    await withSecret('E401','签库',root,one)
    assert.deepEqual([sha(idx),sha(sig)],before)
    fs.writeFileSync(sig+'.qimo-lock','另一个签发者')
    await withSecret('E401','签库',root,two)
    assert.deepEqual([sha(idx),sha(sig)],before)
    assert.equal(fs.readFileSync(sig+'.qimo-lock','utf8'),'另一个签发者')
    fs.unlinkSync(sig+'.qimo-lock')
    await withSecret('','签库',root,two)
    const b=JSON.parse(fs.readFileSync(idx))
    assert.equal(b.revision,2)
    assert.deepEqual(b.rotations,a.rotations)
    await withSecret('E401','签库',root,two,'--交接',pub1)
    await q('逛包',root,'--公钥',pub1,'--索引摘要',sha(idx))
    // Independent verification of the actual domain and raw P-256 encoding.
    const raw=Buffer.from(a.rotations[0].key,'hex')
    const key={kty:'EC',crv:'P-256',x:raw.subarray(8,40).toString('base64url'),y:raw.subarray(40).toString('base64url')}
    const proof=Buffer.from(JSON.parse(fs.readFileSync(sig)).数据,'hex')
    assert(verify('sha256',Buffer.from(prefix+'qimo/index/3\n'+fs.readFileSync(idx,'utf8')),
        {key,format:'jwk',dsaEncoding:'ieee-p1363'},proof))
    const failing=sampleRepo('拒绝发布',[['失败样本','测试 “拒绝发布” { 断言 1 == 2 }\n',{}]])
    const old=sha(path.join(failing,'index.json'))
    await withSecret('E401','签库',failing,two,'--验测')
    assert.equal(sha(path.join(failing,'index.json')),old)
    assert(!fs.existsSync(path.join(failing,'index.qsig')))
    return multifile(withSecret,one,pub1)
}

async function multifile(withSecret,priv,pub) {
    const dir=tmp('多文件源码'),repo=tmp('多文件仓')
    fs.mkdirSync(dir)
    const list=path.join(dir,'包.json'),idx=path.join(repo,'index.json')
    const head=tmp('基础库.qm')
    fs.writeFileSync(head,'函数 基础值（） → 整数 { 返回 7 }\n测试 “底层用例” { 断言 基础值（） == 7 }\n')
    await q('入库',head,'1.0.0',repo,'测试许可','--验测')
    const original=sha(idx)
    const upload=['入库',dir,'1.0.0',repo,'测试许可','基础库@^1.0.0','--验测']
    const Name='组合库',Files=['内部.qm','接口.qm']
    const raw=['\uFEFF引入 “@基础库” 为 底\n私有 函数 隐藏值（） → 整数 { 返回 底.基础值（）+5 }',
        '函数 组合值（） → 整数 { 返回 隐藏值（） }\r\n测试 “组合测试” { 断言 组合值（） == 12 }\r\n']
    fs.writeFileSync(path.join(dir,'未发布.qm'),'输出（“这份文件不属于包”）\n')
    Files.forEach((n,i)=>fs.writeFileSync(path.join(dir,n),raw[i]))
    for(const bad of [[],['../基础库.qm'],['..\\基础库.qm'],['C:\\基础库.qm'],['NUL.qm'],['内部.qm','内部.qm'],
        ['A.qm','a.qm'],['内部.qkey'],['未发布.qm'],['内部.qm','缺失.qm']]){
        fs.writeFileSync(list,wire({Name,Files:bad}))
        await fail(...upload)
    }
    assert.equal(sha(idx),original)
    assert.equal(fs.readdirSync(repo).length,2)
    fs.writeFileSync(list,wire({Name,Files}))
    await fail('入库',dir,'1.0.0',repo,'测试许可','--验测')
    await q(...upload)
    await withSecret('','签库',repo,priv,'--验测')
    const trust=['--公钥',pub]
    await q('验库',repo,...trust)
    const index=JSON.parse(fs.readFileSync(idx))
    const meta=index.Packages.find(m=>m.Name===Name)
    const archive=path.join(repo,meta.BlobSHA+'.qmp')
    const body=fs.readFileSync(archive,'utf8')
    const packed=JSON.parse(body)
    assert.equal(packed.Format,3)
    assert.deepEqual(packed.Files,Files.map((Path,i)=>({Path,SHA256:digest(raw[i]),Code:raw[i]})))
    assert(!body.includes('这份文件不属于包'))
    const pathA=project('多文件使用')
    fs.writeFileSync(path.join(pathA,'主程序.qm'),'引入 “@组合库” 为 库\n输出（库.组合值（））\n')
    await q('取包',pathA,repo,'组合库@1.0.0',...trust)
    await q('锁定',pathA)
    assert.equal(await q('运行',pathA),'12')
    const installed=path.join(pathA,'包','组合库.qm')
    assert.equal(sha(installed),meta.SourceSHA)
    const graph=path.join(pathA,'包','依赖.lock')
    const restore=project('多文件重装')
    await q('复装',restore,repo,graph,...trust)
    assert.equal(sha(path.join(restore,'包','组合库.qm')),meta.SourceSHA)

    // Recompute the outer digest. Member verification must still reject the forgery.
    const tampered=tmp('多文件改动')
    fs.mkdirSync(tampered)
    const altered=body.replace(packed.Files[0].SHA256,'0'.repeat(64))
    const badHash=digest(altered)
    fs.writeFileSync(path.join(tampered,badHash+'.qmp'),altered)
    const base=index.Packages[0]
    fs.copyFileSync(path.join(repo,base.BlobSHA+'.qmp'),path.join(tampered,base.BlobSHA+'.qmp'))
    fs.writeFileSync(path.join(tampered,'index.json'),wire({Format:2,Packages:[base,{...meta,BlobSHA:badHash}],撤回:[]}))
    const clean=project('多文件拒绝')
    assert.match(await fail('取包',clean,tampered,'组合库@1.0.0'),/成员摘要不符/)
    assert(!fs.existsSync(path.join(clean,'包')))
    await q('撤回',repo,'组合库@1.0.0')
    await fail('逛包',repo,...trust)
    await withSecret('','签库',repo,priv)
    assert.equal(JSON.parse(fs.readFileSync(idx)).revision,index.revision+1)
    await fail('复装',clean,repo,graph,...trust)
    assert(!fs.existsSync(path.join(clean,'包')))
    return {archiveSHA256:meta.BlobSHA,sourceSHA256:meta.SourceSHA,graphSHA256:sha(graph)}
}
function sampleRepo(folder,packages) {
    const root=tmp(folder)
    fs.mkdirSync(root)
    const Packages=packages.map(([Name,Code,Requires,Version='1.0.0'])=>{
        const meta={Name,Version,SourceSHA:digest(Code),BlobSHA:'',Minimum:'1.0.0',License:'临时测试',Requires}
        const data=wire({Format:2,Package:meta,Code})
        const BlobSHA=digest(data)
        fs.writeFileSync(path.join(root,BlobSHA+'.qmp'),data)
        return {...meta,BlobSHA}
    })
    fs.writeFileSync(path.join(root,'index.json'),wire({Format:2,Packages,撤回:[]}))
    return root
}
async function versionRanges() {
    const text='函数 样本值（） → 整数 { 返回 1 }\n'
    const body='引入 “@基础库” 为 共\n函数 引用值（） → 整数 { 返回 共.样本值（） }\n'
    // SemVer 2.0.0 §11 的顺序。每对高低版本逆序入库，避免碰巧取到最后插入的一项。
    const chain = ['alpha','alpha.1','alpha.beta','beta','beta.2','beta.11','rc.1']
        .map(tag=>'1.0.0-'+tag).concat('1.0.0')
    const huge='1.0.0-'+'1'.repeat(122)
    const cases=[
        ...chain.slice(1).map((v,i)=>['顺序库'+i,'^'+chain[i],[v,chain[i]],v]),
        ['精确库','0.0.0',['0.0.0','0.0.1'],'0.0.0'],
        ['零次库','^0.0.7',['0.0.7','0.0.8','0.1.0'],'0.0.7'],
        ['补丁库','~0.0.7',['0.0.7','0.0.9','0.1.0'],'0.0.9'],
        ['次版库','^0.2.0',['0.2.1','0.3.0','0.2.3'],'0.2.3'],
        ['主版库','^1.2.0',['1.2.0','1.10.0','1.9.9','2.0.0'],'1.10.0'],
        ['预览库','^0.0.7-rc.9',['0.0.7-rc.10','0.0.7-rc.9','0.0.8-alpha'],'0.0.7-rc.10'],
        ['仅正式库','^1.0.0',['1.2.0','1.3.0-beta.1','1.3.0-beta.2'],'1.2.0'],
        ['先行库','~1.2.3-beta',['1.2.3-beta.8','1.2.4-alpha','1.2.3-rc-X'],'1.2.3-rc-X'],
        ['先行转正库','^0.2.0-rc.1',['0.2.1','0.2.0','0.2.2-alpha','0.3.0'],'0.2.1'],
        ['混合库','~1.0.0-X',['1.0.0-A','1.0.0-x','1.0.0-X.1'],'1.0.0-x'],
        ['大数库','^1.0.0-0',[huge,'1.0.0-'+'9'.repeat(121)],huge],
        ['指定构建库','1.0.0-rc.1+001',['1.0.0-rc.1+001','1.0.0-rc.1+002','1.0.0'],'1.0.0-rc.1+001'],
        ['同级库','^1.2.3+b',['1.2.3+b','1.2.3+a','1.2.3'],'1.2.3'],
        ['同级附注库','~1.2.3',['1.2.3+a.2','1.2.3+a.10','1.2.3+b'],'1.2.3+a.10'],
        ['极限库','^999999.0.0',['999999.0.0','999999.999999.999999'],'999999.999999.999999']
    ]
    const repo=sampleRepo('版本约束',[
        ...cases.flatMap(([name,,versions])=>versions.map(v=>[name,text,{},v])),
        ['弃用库',text,{},'1.0.0'],['弃用库',text,{},'1.1.0+003'],
        ['预览依赖库',text,{},'1.1.0-beta.1'],['预览依赖库',text,{},'1.1.0-beta.2'],
        ['仅构建库',text,{},'1.0.0+x'],
        ['基础库',text,{},'1.0.0'],['基础库',text,{},'1.0.1'],
        ['引用库',body,{基础库:'1.0.1'},'1.0.0'],['引用库',body,{基础库:'1.0.1'},'1.0.1'],
        ['引用库',body,{基础库:'1.0.0'},'1.0.2'],['引用库',text,{},'2.0.0']
    ])
    const root=project('零版约束')
    fs.writeFileSync(path.join(root,'主程序.qm'),'输出（1）\n')
    const graph=path.join(root,'包','依赖.lock')
    const installed=()=>JSON.parse(fs.readFileSync(graph)).Packages
    for(const req of ['精确库@','精确库@*','精确库@^','精确库@~^0.0.0','精确库@0.00.0','../坏库@1.0.0',
        '预览依赖库@^1.0.0','仅构建库@1.0.0','仅构建库@1.0.0+y','指定构建库@1.0.0-rc.1']){
        await fail('取包',root,repo,req)
        assert(!fs.existsSync(path.dirname(graph)))
    }
    const id='弃用库@1.1.0+003', reason='请改用仍受支持的版本'
    const indexPath=path.join(repo,'index.json')
    await q('弃用',repo,id,reason)
    const published=sha(indexPath)
    assert((await q('逛包',repo,'弃用库')).includes('已弃用 '+reason))
    for(const [bad,why] of [[id,reason],['弃用库@1.0.0',' '],['弃用库@1.0.0','a'.repeat(257)],
        ['弃用库@1.1.0',reason],['弃用库@^1.0.0',reason]]) {
        await fail('弃用',repo,bad,why)
        assert.equal(sha(indexPath),published)
    }
    await q('取包',root,repo,...cases.map(([n,range])=>n+'@'+range),'引用库@1.0.0')
    for(const [name,,,expected] of cases)assert.equal(installed()[name].Version,expected)
    assert.equal(installed().基础库.Version,'1.0.1')
    await q('加包',root,repo,'弃用库@^1.0.0','预览依赖库@1.1.0-beta.1')
    assert.equal(installed().弃用库.Version,'1.0.0')
    assert((await q('升包',root,repo,id,'预览依赖库@^1.1.0-beta.1')).includes('已弃用 '+id+' '+reason))
    assert.equal(installed().预览依赖库.Version,'1.1.0-beta.2')
    assert.equal(installed().弃用库.Version,'1.1.0+003')
    await q('升包',root,repo,'同级库@1.2.3+b')
    await q('升包',root,repo,'同级库@^1.2.3')
    assert.equal(installed().同级库.Version,'1.2.3+b')
    const old=sha(graph)
    await fail('升包',root,repo,'预览依赖库@1.1.0-beta.1')
    await fail('升包',root,repo,'引用库@1.0.2')
    assert.equal(sha(graph),old)
    await q('升包',root,repo,'引用库@^1.0.0')
    assert.equal(installed().引用库.Version,'1.0.1')
    assert.equal(installed().基础库.Version,'1.0.1')
    await q('升包',root,repo,'引用库@2.0.0')
    assert(!Object.hasOwn(installed(),'基础库'))
    const clean=project('复装拒绝旧图')
    const invalid=tmp('无效依赖.lock')
    const data=JSON.parse(fs.readFileSync(graph))
    for (const bad of ['../引用库','NUL','错误:名']) {
        fs.writeFileSync(invalid,wire({...data,Roots:{[bad]:'2.0.0'}}))
        await fail('复装',clean,repo,invalid)
        assert(!fs.existsSync(path.join(clean,'包')))
    }
    const report={graphSHA256:sha(graph)}
    assert((await q('复装',clean,repo,graph)).includes('已弃用 '+id+' '+reason))
    assert.equal(sha(path.join(clean,'包','依赖.lock')),report.graphSHA256)
    return report
}
async function lifecycle() {
    const root=project('调整根依赖')
    const main=path.join(root,'主程序.qm')
    fs.writeFileSync(main,'输出（1）\n')
    const tree=path.join(root,'包')
    const lock=path.join(root,'契墨.lock')
    const graph=()=>JSON.parse(fs.readFileSync(path.join(tree,'依赖.lock')))
    const snapshot=()=>Object.fromEntries(fs.readdirSync(tree).sort().map(n=>[n,sha(path.join(tree,n))]))
    const add=['加包',root,repo,'计词@1.0.1',...trust]
    const upgrade=['升包',root,repo,'流式JSON@^1.0.0',...trust]
    await q('加包',root,repo,'流式JSON@1.0.0',...trust)
    await q('锁定',root)
    const first=snapshot(),old=sha(lock)
    fs.writeFileSync(path.join(tree,'用户资料.txt'),'必须保留')
    await fail(...add)
    assert.equal(fs.readFileSync(path.join(tree,'用户资料.txt'),'utf8'),'必须保留')
    fs.unlinkSync(path.join(tree,'用户资料.txt'))
    for(const lock of ['包.qimo-lock','契墨.lock.qimo-lock']){
        fs.writeFileSync(path.join(root,lock),'占用')
        await fail(...add)
        assert.equal(fs.readFileSync(path.join(root,lock),'utf8'),'占用')
        fs.unlinkSync(path.join(root,lock))
    }
    assert.deepEqual(snapshot(),first)
    await fail('升包',root,repo,'计词@1.0.1',...trust)
    await q(...add)
    assert.equal(graph().Packages.流式JSON.Version,'1.0.0')
    assert.equal(graph().Packages.计词.Version,'1.0.1')
    assert.equal(sha(lock),old)
    await fail('核包',root)
    await fail(...upgrade)
    await q('锁定',root)
    await fail(...add)
    const second=snapshot()
    const src=path.join(tree,'计词.qm'),source=fs.readFileSync(src)
    fs.appendFileSync(src,'\n# 未审阅的变更')
    await fail(...upgrade)
    await fail('删包',root,'计词')
    assert.match(fs.readFileSync(src,'utf8'),/未审阅的变更/)
    fs.writeFileSync(src,source)
    assert.deepEqual(snapshot(),second)
    await q(...upgrade)
    assert.equal(graph().Packages.流式JSON.Version,'1.0.1')
    await q('锁定',root)
    await fail('升包',root,repo,'流式JSON@1.0.0',...trust)
    await fail('删包',root,'计词','计词')
    await q('删包',root,'计词')
    assert.deepEqual(Object.keys(graph().Packages),['流式JSON'])
    await q('锁定',root)
    await q('删包',root,'流式JSON')
    assert(!fs.existsSync(tree))
    await fail('核包',root)
    await q('锁定',root)
    await q('核包',root)
    assert.deepEqual(fs.readdirSync(root).sort(),['主程序.qm','契墨.json','契墨.lock'].sort())
    const local=sampleRepo('传递依赖',[
        ['底层','函数 基础值（） → 整数 { 返回 5 }\n',{}],
        ['甲库','引入 “@底层” 为 共\n函数 甲值（） → 整数 { 返回 共.基础值（） }\n',{底层:'1.0.0'}],
        ['乙库','引入 “@底层” 为 共\n函数 乙值（） → 整数 { 返回 共.基础值（） }\n',{底层:'1.0.0'}],
    ])
    await q('加包',root,local,'甲库@1.0.0','乙库@1.0.0')
    await q('锁定',root)
    await fail('删包',root,'底层')
    await q('删包',root,'甲库')
    assert.deepEqual(Object.keys(graph().Packages).sort(),['乙库','底层'].sort())
    await q('锁定',root)
    await q('删包',root,'乙库')
    assert(!fs.existsSync(tree))
}

async function run() {
    server.listen(0,'127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    const remote = url+'/signed'
    await freshness(url)
    const members=await signing()
    await lifecycle()
    const ranges=await versionRanges()
    const listing = await q('逛包',repo,'流式JSON',...trust)
    assert.match(listing,/流式JSON@1\.0\.1/)
    const pin = sha(file('index.json'))
    if(index.Format===3){
        assert.equal(index.root,JSON.parse(fs.readFileSync(pub)).数据)
        assert(Number.isSafeInteger(index.revision) && index.revision > 0)
        assert.equal(await q('逛包',remote,'流式JSON',...trust),listing)
    } else {
        assert.equal(index.Format,2)
        await fail('逛包',remote,'流式JSON',...trust)
    }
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
    assert.equal(tests.length,index.Packages.length-yanked.length)
    for(const {Name,Version,SourceSHA} of index.Packages){
        if(!yanked.includes(Name+'@'+Version))assert(tests.includes('验测通过 '+Name+'@'+Version+' '+SourceSHA))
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
    // Format 3 要求规范的尾部 LF。先确认草稿可读，再核对复装失败确实由撤回触发。
    fs.writeFileSync(tmp('撤回','index.json'),wire({...index,撤回:[...yanked,'流式JSON@1.0.1']}))
    assert.match(await q('逛包',withdrawn,'流式JSON'),/流式JSON@1\.0\.1.*已撤回/)
    for(const m of Object.values(g.Packages))fs.copyFileSync(file(m.BlobSHA+'.qmp'),tmp('撤回',m.BlobSHA+'.qmp'))
    assert.match(await fail('复装',second,withdrawn,graph),/已撤回/)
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
    const proof={schema:'qimo/registry/1',format:index.Format,revision:index.revision??0,indexSHA256:sha(file('index.json')),publicSHA256:sha(pub),tests,chosen,hashes,members,ranges,count}
    if(report)fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'})
    console.log('仓库验收通过',count,'次命令，',tests.length,'个有效版本，项目锁',chosen.lockSHA256)
}
run().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{
    server.close()
    server.closeAllConnections()
    fs.rmSync(scratch,{recursive:true,force:true,maxRetries:3})
})
