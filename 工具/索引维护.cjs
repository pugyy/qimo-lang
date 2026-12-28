// node 工具/索引维护.cjs 工具路径 [--预警天数 30] [--基准 40位提交] [--续签公钥 文件.qpub] [--候选 目录 | --离线包] [--json]
// 在仓库或解压目录运行。只读本地输入，不执行包代码。签名、期限和公钥交接由受信工具核验。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {createHash} = require('node:crypto')
const {spawnSync} = require('node:child_process')
const {isDeepStrictEqual} = require('node:util')

const rootPin = '35f310d41bc94b47099aec750a6bcc98b640b0effa19d2112426b63cd34f12e8'
const pages = 'https://pugyy.github.io/qimo-lang/packages'
const github = 'https://github.com/pugyy/qimo-lang/tree/'
const raw = 'https://raw.githubusercontent.com/pugyy/qimo-lang/'
const limit = 8 << 20
const headers = ['index.json','index.qsig','qimo.qpub']
const sha = b => createHash('sha256').update(b).digest('hex')
const revision = s => /^[0-9a-f]{40}$/.test(s)
const stamp = n => new Date(n * 1000).toISOString().slice(0,19).replace('T',' ')+' UTC'
const identity = p => p.Name+'@'+p.Version
const fail = message => { throw new Error(message) }
const need = (ok, message) => { if (!ok) fail(message) }
const usage = 'node 工具/索引维护.cjs 工具路径 [--预警天数 30] [--基准 40位提交] [--续签公钥 文件.qpub] [--候选 目录 | --离线包] [--json]\nnode 工具/索引维护.cjs --自检'

function options(argv) {
    const [tool,...args] = argv
    need(tool && !tool.startsWith('--'),usage)
    const opt = {tool:path.resolve(tool),days:30}
    const seen = new Set()
    while (args.length) {
        const key = args.shift()
        need(!seen.has(key),'选项重复 '+key)
        seen.add(key)
        if (key === '--json') opt.json = true
        else if (key === '--离线包') opt.archive = true
        else {
            const v = args.shift()
            need(v && !v.startsWith('--'),usage)
            if (key === '--候选') opt.candidate = path.resolve(v)
            else if (key === '--基准' && revision(v)) opt.base = v
            else if (key === '--续签公钥' && /\.qpub$/i.test(v)) opt.expected = path.resolve(v)
            else if (key === '--预警天数' && /^(0|[1-9]\d{0,2})$/.test(v) && +v <= 366) opt.days = +v
            else fail(usage)
        }
    }
    need(!(opt.archive && (opt.base || opt.candidate)),'--离线包 不读取 Git，不能与 --基准 或 --候选 并用')
    return opt
}

function read(file, cap = limit) {
    const st = fs.lstatSync(file)
    need(st.isFile() && st.size <= cap,'需要容量范围内的普通文件 '+file)
    const bytes = fs.readFileSync(file)
    need(bytes.length === st.size,'核验期间文件大小发生变化 '+file)
    return bytes
}

function git(args, input) {
    // 部分克隆也不得触发隐式下载。没有所需的对象时请先准备完整仓库。
    const env = {...process.env, GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:'',
        GIT_NO_REPLACE_OBJECTS:'1', GIT_OPTIONAL_LOCKS:'0', GIT_TERMINAL_PROMPT:'0'}
    const r = spawnSync('git', args, {env,input,windowsHide:true,timeout:30000,maxBuffer:limit})
    if (r.error) throw r.error
    need(r.status === 0,'无法在本地核对 Git 历史，请检查提交、历史深度及所在目录。git '+args.join(' '))
    return r.stdout
}
const gitText = (...args) => git(args).toString('utf8').trim()

function headerSet(get) {
    const files = Object.fromEntries(headers.map(n=>[n,get(n)]))
    need(sha(files['qimo.qpub']) === rootPin,'根公钥文件的 SHA-256 与受信指纹不符')
    const bytes = files['index.json']
    const idx = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
    need([2,3].includes(idx.Format) && Array.isArray(idx.Packages),'无法识别本地索引')
    return {files,idx,digest:sha(bytes)}
}

function baseline(commit) {
    need(revision(commit),'历史基准需要完整提交号')
    git(['merge-base','--is-ancestor',commit,'HEAD'])
    return {commit,...headerSet(name=>git(['cat-file','blob',commit+':packages/'+name]))}
}

function docs(current) {
    const doc = read(path.join('docs','索引安全.md')).toString('utf8')
    const all = (re, wanted, what, min=1) => {
        const values = Array.from(doc.matchAll(re), m=>m[1])
        need(values.length >= min && values.every(v=>v===wanted),'docs/索引安全.md 中的'+what+'未与本期同步')
    }
    const fixed = doc.match(/^\$repo\s*=\s*'https:\/\/raw\.githubusercontent\.com\/pugyy\/qimo-lang\/([0-9a-f]{40})\/packages'\s*$/m)
    need(fixed,'缺少固定提交的仓库地址')
    const commit = fixed[1]
    all(/^\$repo\s*=\s*'([^']+)'/gm,raw+commit+'/packages','原始归档地址')
    all(/\[固定提交\]\(([^)]+)\)/g,github+commit+'/packages','固定提交链接')
    all(/\[托管目录\]\(([^)]+)\)/g,pages+'/index.json','Pages 地址')
    all(/^\$pin\s*=\s*'([^']+)'/gm,current.digest,'索引摘要',2)
    all(/Get-FileHash[^\n]*?-ne\s*'([^']+)'/g,rootPin,'根公钥指纹',2)
    need(doc.includes('第 '+current.idx.revision+' 期在 '+stamp(current.idx.expiresAt)+' 到期'),
        'docs/索引安全.md 中的修订与到期时间已过时')
    return commit
}

// 同一临时路径重放仍有效的前期和本期，让两种宿主复用实际的历史校验。
// 历史索引如已到期，只用受信 Git 提交比较其记录，不调整时钟或把旧索引交给安装命令。
function checkSignatures(tool, history, current) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-index-review-'))
    try {
        const dir = path.join(temp,'packages')
        fs.mkdirSync(dir)
        const env = {...process.env}
        for (const name of ['HOME','USERPROFILE','LOCALAPPDATA','APPDATA','XDG_CONFIG_HOME',
            'XDG_CACHE_HOME','TMPDIR','TMP','TEMP']) env[name] = temp
        function verify(item) {
            for (const name of headers) fs.writeFileSync(path.join(dir,name),item.files[name])
            const args = ['逛包',dir,'--公钥',path.join(dir,'qimo.qpub'),'--索引摘要',item.digest]
            const r = spawnSync(tool,args,{cwd:temp,env,encoding:'utf8',input:'',windowsHide:true,
                timeout:120000,maxBuffer:limit})
            if (r.error) throw r.error
            need(r.status === 0,'工具核验失败 '+(item.commit || '本期')+' '+
                (r.stdout+r.stderr).trim().replace(/\s+/g,' ').slice(0,500))
        }
        for (const item of history) {
            if (item.idx.Format === 3 && item.idx.expiresAt <= Math.floor(Date.now()/1000)) {
                item.proof = 'git-only-expired'
            } else {
                verify(item)
                item.proof = 'verified'
            }
        }
        verify(current)
    } finally {
        fs.rmSync(temp,{recursive:true,force:true,maxRetries:3})
    }
}

function continuity(old, next, advance) {
    const a = old.idx, b = next.idx
    const before = a.Format === 3 ? a.revision : 0
    need(b.revision >= before,'索引修订号回退')
    if (advance) need(b.revision > before,'待发布的索引必须提高修订号')
    if (b.revision === before) need(old.digest === next.digest,'相同修订的索引字节已改变')
    if (a.Format === 3) {
        need(b.issuedAt >= a.issuedAt,'签发时间早于已发布索引')
        need(b.root === a.root,'信任根发生变化')
        for (const [i,step] of a.rotations.entries()) {
            need(isDeepStrictEqual(b.rotations[i],step),'已发布的公钥交接被移除或改写')
        }
        for (const step of b.rotations.slice(a.rotations.length)) {
            need(step.revision > before+1,'新交接没有提前至少一期公布')
        }
    }
    const versions = new Map(b.Packages.map(p=>[identity(p),p]))
    for (const pkg of a.Packages) {
        const id = identity(pkg)
        need(versions.has(id),'已公开版本消失，请保留归档并用撤回标记 '+id)
        need(isDeepStrictEqual(versions.get(id),pkg),'已公开归档或元数据被替换 '+id)
    }
    const withdrawn = new Set(b.撤回)
    for (const key of a.撤回 || []) need(withdrawn.has(key),'已撤回版本重新出现 '+key)
    for (const [key,reason] of Object.entries(a.弃用 || {})) {
        need(b.弃用?.[key] === reason,'已公开弃用公告被移除或改写 '+key)
    }
}

function treeFor(commit) {
    git(['merge-base','--is-ancestor',commit,'HEAD'])
    const tree = gitText('rev-parse','--verify',commit+':packages')
    need(revision(tree) && tree === gitText('rev-parse','--verify','HEAD:packages'),
        '文档固定提交与 HEAD 的 packages 目录不同')
    const objects = new Map()
    for (const entry of git(['ls-tree','-z',tree]).toString('utf8').split('\0')) {
        if (!entry) continue
        const row = entry.match(/^100644 blob ([0-9a-f]{40})\t([^\t\n]+)$/)
        need(row,'提交含非普通文件或不规范文件模式')
        objects.set(row[2],row[1])
    }
    return {tree,objects}
}

function inventory(dir, current, published) {
    const files = new Set(headers)
    for (const p of current.idx.Packages) {
        need(/^[0-9a-f]{64}$/.test(p.BlobSHA),'归档摘要无效')
        files.add(p.BlobSHA+'.qmp')
    }
    const entries = fs.readdirSync(dir)
    need(entries.length === files.size && entries.every(n=>files.has(n)),
        '目录有缺失或未登记文件，请只保留 index.json、index.qsig、qimo.qpub 和索引引用的归档')
    if (published) need(published.objects.size === files.size,'固定提交与本地文件清单不一致')
    for (const name of files) {
        const bytes = read(path.join(dir,name))
        if (name.endsWith('.qmp')) need(sha(bytes)+'.qmp' === name,'归档摘要不符 '+name)
        else need(current.files[name].equals(bytes),'核验期间索引文件已改变 '+name)
        if (published) {
            const object = git(['hash-object','--stdin'],bytes).toString('ascii').trim()
            need(published.objects.get(name) === object,'文件未与固定提交同步 '+name)
        }
    }
    return files.size - headers.length
}

function keySchedule(index, expected) {
    const fingerprint = key => sha(Buffer.from(key,'hex'))
    let active = index.root, pending
    for (const step of index.rotations) {
        if (step.revision <= index.revision) active = step.key
        else pending = step
    }
    const next = pending?.key || active
    if (expected) {
        // 只核对独立渠道确认的下一期公钥。当前索引仍由契墨从根公钥开始完整核签。
        const key = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(expected))
        need(key.格式 === 'qimo-p256-public/1' && key.数据 === next,'指定的续签公钥与下一期授权公钥不符')
    }
    return {rotations:index.rotations.length, activeKeySHA256:fingerprint(active),
        nextSigningKeySHA256:fingerprint(next),nextKeyChecked:Boolean(expected),
        handoverRevision:pending?.revision ?? null}
}

function priorReleases(opt) {
    // 候选尚未提交，须对比 HEAD。交付复核先确认 HEAD 的目录与文档，再比上次变更。
    const history = gitText('rev-list','--first-parent','--max-count=2','HEAD','--','packages/index.json').split(/\s+/)
    const previous = history[opt.candidate ? 0 : 1]
    need(revision(previous),'缺少上次索引提交，请准备完整历史。解压包可单独运行 --离线包')
    const entries = [baseline(previous)]
    if (opt.base && opt.base !== previous) {
        const extra = baseline(opt.base)
        if (extra.digest !== entries[0].digest) {
            git(['merge-base','--is-ancestor',opt.base,previous])
        }
        entries.unshift(extra)
    }
    return entries
}

function changes(old, now) {
    if (!old) return null
    const added = (a,b) => {
        const seen = new Set(a)
        return b.filter(name=>!seen.has(name))
    }
    return {
        published:added(old.Packages.map(identity),now.Packages.map(identity)),
        withdrawn:added(old.撤回 || [],now.撤回),
        deprecated:added(Object.keys(old.弃用 || {}),Object.keys(now.弃用 || {}))
    }
}

function expiration(expires, days, now) {
    const remainingSeconds = expires - now
    need(remainingSeconds > 0,'索引已到期，需由授权维护者续签')
    return {status:remainingSeconds <= days*86400 ? 'renewal_due' : 'ok',
        warningDays:days,remainingSeconds,wholeDaysLeft:Math.floor(remainingSeconds/86400)}
}

function audit(opt) {
    const dir = opt.candidate || 'packages'
    need(fs.lstatSync(dir).isDirectory(),'请提供普通仓库目录')
    const current = headerSet(name=>read(path.join(dir,name)))
    const idx = current.idx
    need(idx.Format === 3,'本期官方仓库必须为 Format 3')
    const history = opt.archive ? [] : priorReleases(opt)
    checkSignatures(opt.tool,history,current)
    for (const old of history) continuity(old,current,Boolean(opt.candidate))
    const fixed = opt.candidate ? null : docs(current)
    const published = fixed && !opt.archive ? treeFor(fixed) : null
    const archives = inventory(dir,current,published)
    return {
        schema:'qimo/index-maintenance/1',
        mode:opt.candidate ? 'candidate' : opt.archive ? 'offline' : 'checkout',
        ...expiration(idx.expiresAt,opt.days,Math.floor(Date.now()/1000)),
        revision:idx.revision,issuedAt:idx.issuedAt,expiresAt:idx.expiresAt,
        issuedUTC:stamp(idx.issuedAt),expiresUTC:stamp(idx.expiresAt),
        indexSHA256:current.digest,rootFileSHA256:rootPin,
        signing:keySchedule(idx,opt.expected ? read(opt.expected,4096) : null),
        names:new Set(idx.Packages.map(p=>p.Name)).size,versions:idx.Packages.length,archives,
        withdrawn:idx.撤回.length,deprecated:Object.keys(idx.弃用 || {}).length,
        fixedCommit:fixed,verifiedTree:published?.tree || null,
        pagesIndex:pages+'/index.json',fixedDirectory:fixed ? raw+fixed+'/packages' : null,
        history:history.map(({commit,idx,digest,proof})=>({
            commit,format:idx.Format,revision:idx.revision ?? null,indexSHA256:digest,proof
        })),
        changes:changes(history.at(-1)?.idx,idx)
    }
}

function show(report) {
    const r = report
    console.log('官方目录第 '+r.revision+' 期，'+r.names+' 个包名，'+r.versions+' 个版本，'+r.archives+' 份归档')
    console.log('索引 SHA-256 '+r.indexSHA256)
    console.log('到期 '+r.expiresUTC+'，剩余 '+r.wholeDaysLeft+' 个整天，预警阈值 '+r.warningDays+' 天')
    console.log('下期签发公钥 SHA-256（ECS1） '+r.signing.nextSigningKeySHA256)
    if (r.signing.nextKeyChecked) console.log('已核对独立提供的续签公钥')
    if (r.signing.handoverRevision) console.log('公钥交接将在第 '+r.signing.handoverRevision+' 期生效')
    if (r.mode === 'checkout') console.log('文档固定提交 '+r.fixedCommit+'，与 HEAD 的 packages 树和本地文件一致')
    if (r.mode === 'candidate') console.log('候选目录尚未检查文档，请提交目录后更新文档并复核')
    if (r.mode === 'offline') console.log('离线包只检查本地目录和文档，未核对 Git 提交与跨期历史')
    for (const item of r.history) console.log('对比 '+item.commit+(item.proof === 'verified' ? '，已核签' : '，已到期，只比较 Git 记录'))
    if (r.changes) {
        for (const [field,title] of [['published','新增'],['withdrawn','撤回'],['deprecated','弃用']]) {
            const list = r.changes[field]
            if (list.length) console.log(title+' '+list.join('、'))
        }
    }
    console.log(r.status === 'renewal_due' ? '索引临近到期，请安排续签' : '本地核对通过')
}

// 纯数据转移规则。签名与跨宿主验测由已有的仓库验收、仓库互通覆盖。
function selfTest() {
    const assert = require('node:assert/strict')
    const pkg = {Name:'例',Version:'1.2.3+1',BlobSHA:'A'}
    const step = {revision:4,key:'BC',signature:'S'}
    const id = identity(pkg)
    const a = {Format:3,Packages:[pkg],撤回:[id],弃用:{[id]:'升级'},root:'AB',rotations:[step],revision:3,issuedAt:100}
    const old = {idx:a,digest:'X'}
    const next = fields => ({idx:{...a,revision:4,issuedAt:101,...fields},digest:'Y'})
    continuity(old,old,false)
    continuity(old,next({}),true)
    continuity({idx:{Format:2,Packages:[pkg]}},next({revision:1,rotations:[]}),true)
    const reject = (fields,re) => assert.throws(()=>continuity(old,next(fields),false),re)
    assert.throws(()=>continuity(old,old,true),/提高修订号/)
    reject({revision:2},/回退/)
    reject({revision:3},/相同修订/)
    reject({issuedAt:99},/签发时间/)
    reject({Packages:[]},/消失/)
    reject({Packages:[{...pkg,BlobSHA:'B'}]},/替换/)
    reject({撤回:[]},/重新出现/)
    reject({弃用:{}},/弃用/)
    reject({root:'ABCD'},/信任根/)
    reject({rotations:[]},/交接/)
    reject({rotations:[{...step,signature:'T'}]},/交接/)
    const before = {idx:{...a,rotations:[]}}
    assert.throws(()=>continuity(before,next({rotations:[step]}),true),/提前/)
    continuity(old,next({rotations:[step,{revision:5,key:'CD'}]}),true)
    const publicFile = key => Buffer.from(JSON.stringify({格式:'qimo-p256-public/1',数据:key}))
    assert.equal(keySchedule(a,publicFile(step.key)).nextSigningKeySHA256,keySchedule(next({}).idx).activeKeySHA256)
    assert.throws(()=>keySchedule(a,publicFile(a.root)),/续签公钥/)
    assert.equal(expiration(86401,1,1).status,'renewal_due')
    assert.equal(expiration(86402,1,1).status,'ok')
    assert.throws(()=>expiration(1,0,1),/已到期/)
    assert.deepEqual(changes({Packages:[]},a),{published:[id],withdrawn:[id],deprecated:[id]})
    console.log('索引维护规则自检通过')
}

const args = process.argv.slice(2)
try {
    if (args.length === 1 && args[0] === '--自检') selfTest()
    else if (args.length === 1 && args[0] === '--help') console.log(usage)
    else {
        const opt = options(args)
        const report = audit(opt)
        if (opt.json) console.log(JSON.stringify(report))
        else show(report)
        if (report.status === 'renewal_due') process.exitCode = 2
    }
} catch (err) {
    if (args.includes('--json')) console.log(JSON.stringify({schema:'qimo/index-maintenance/1',status:'failed',error:err.message}))
    else console.error('索引维护检查失败，'+err.message)
    process.exitCode = 1
}
