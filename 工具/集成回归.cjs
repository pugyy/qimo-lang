// 独立进程验证调试器、语言服务、包复装和两个编译目标。只依赖 Node 内置模块。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawnSync, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { createHash } = require('node:crypto')
const [tool, work, mode] = process.argv.slice(2)
const temp = file => path.join(work, file)
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function save(file, text) {
    const target = temp(file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
    return target
}
function run(exe, args, input = '', reject = '') {
    const r = spawnSync(exe, args, { input, timeout: 90000, windowsHide: true, maxBuffer: 16 << 20 })
    if (r.error) throw r.error
    const log = (r.stdout.toString() + r.stderr.toString()).trim().replaceAll('\r\n', '\n')
    assert.equal(r.signal, null, log)
    assert.ok(reject ? r.status > 0 && log.includes(reject) : r.status === 0, args.join(' ') + '\n' + log)
    return log
}
const q = (...args) => run(tool, args)
const fail = (code, ...args) => run(tool, args, '', code)

function constantRemainder() {
    const div = new Set([3n, 5n, 7n, 9n, 11n, 13n, 19n, 53n, 97n, 100n, 12289n, 999999937n])
    for (let n=1n; n<=31n; n++)
        for (const d of [(1n<<n)-1n, 1n<<n, (1n<<n)+1n]) if (d < 1n<<31n) div.add(d)
    let state = 15773n
    const next = () => state = BigInt.asUintN(64, state*6364136223846793005n+1442695040888963407n)
    for (let i=0; i<28; i++) div.add(1n+(next()>>33n)%2147483647n)
    const min = -(1n<<63n), max = (1n<<63n)-1n
    const base = [min, min+1n, min+2n, min/2n, -1n, 0n, 1n, max/2n, max-2n, max-1n, max]
    for (let i=0; i<235; i++) base.push(BigInt.asIntN(64, next()))
    let count = 0, source = '权限（终端）\n', checks = ''
    // 除数必须是常量，覆盖寄存器循环里的高积和符号校正，并分别验证从零递增的索引。
    for (const d of div) {
        const xs = new Set(base)
        for (const q of [min/d, -2n, -1n, 1n, 2n, max/d])
            for (const x of [q*d-1n,q*d,q*d+1n]) if (x>=min && x<=max) xs.add(x)
        const input = [...xs], expected = input.map(v=>v%d)
        const sum = input.reduce((s,_,i)=>s+BigInt(i)%d,0n)
        source += `函数 验${d}（） → 布尔 {
    令 原 = [${input.join('，')}]
    令 参照 = [${expected.join('，')}]
    令 可变 错 = 0
    令 可变 和 = 0
    遍历 序 在 范围（0，长度（原）） {
        若 原[序] % ${d} != 参照[序] { 错 = 错 + 1 }
        和 = 和 + 序 % ${d}
    }
    返回 错 == 0 且 和 == ${sum}
}
`
        checks += `断言 验${d}（）\n`
        count += input.length
    }
    const file = save('常量取余.qm',source + checks + '输出（“完成”）\n')
    assert.equal(q('运行',file),'完成')
    console.log('通过  常量取余',div.size,'个除数',count,'个有符号输入及相同数量的非负索引')
}


function packages() {
    const repo = temp('仓库')
    const graph = temp('原/包/依赖.lock')
    const lock = temp('原/契墨.lock')
    for (const name of ['原', '副本', '错配', '撤回后']) {
        save(name + '/契墨.json', '{"入口":"主程序.qm"}')
        save(name + '/主程序.qm', '引入 “@报价”\n输出（报价（80））\n')
    }
    const price = save('报价.qm', '引入 “@取整”\n函数 报价（数：整数） → 整数 { 返回 限额（数，0，50） }\n')
    q('入库', '扩展/取整.qm', '1.0.0', repo, '本地验收')
    q('入库', price, '1.0.0', repo, '本地验收', '取整@^1.0.0')
    q('取包', temp('原'), repo, '报价@~1.0.0')
    fail('E401', '核包', temp('原'))
    const report = JSON.parse(q('锁定', temp('原'), '--json'))
    assert.equal(report.graphSHA256, digest(graph))
    assert.equal(report.lockSHA256, digest(lock))
    assert.equal(Object.keys(report.packages).length, 2)
    assert.equal(q('运行', temp('原')), '50')
    q('入库', '扩展/取整.qm', '1.1.0', repo, '本地验收')
    fs.copyFileSync(lock, temp('副本/契墨.lock'))
    q('复装', temp('副本'), repo, graph)
    const restored = JSON.parse(q('核包', temp('副本'), '--json'))
    assert.deepEqual(restored, {...report, action: '核包'})
    assert.equal(q('运行', temp('副本')), '50')
    fs.copyFileSync(lock, temp('错配/契墨.lock'))
    const other = save('另一份.lock', fs.readFileSync(graph, 'utf8') + '\n')
    fail('E401', '复装', temp('错配'), repo, other)
    assert.ok(!fs.existsSync(temp('错配/包')))
    save('副本/主程序.qm', '输出（1）')
    const stale = JSON.parse(fail('E401', '核包', temp('副本'), '--json'))
    assert.equal(stale.diagnostics[0].code, 'E401')
    fs.appendFileSync(temp('原/包/取整.qm'), '\n# 编辑已锁定的包\n')
    fail('E401', '检查', temp('原'))
    fail('E401', '核包', temp('原'))
    q('撤回', repo, '取整@1.0.0')
    fail('E401', '复装', temp('撤回后'), repo, graph)
    assert.ok(!fs.existsSync(temp('撤回后/包')))
    console.log('通过  传递依赖、复装、锁定项变更、源码变更、撤回')
}

function packageChecks() {
    const registry='packages'
    const pub=path.join(registry,'qimo.qpub')
    assert.equal(digest(pub),'35f310d41bc94b47099aec750a6bcc98b640b0effa19d2112426b63cd34f12e8')
    const catalog=JSON.parse(fs.readFileSync(path.join(registry,'index.json'),'utf8'))
    const items=catalog.Packages
    assert.ok(items.length>=10)
    for(const p of items) {
        assert.match(p.BlobSHA,/^[0-9a-f]{64}$/)
        assert.match(p.Name,/^[\p{L}\p{N}_]+$/u)
        assert.equal(digest(path.join(registry,p.BlobSHA+'.qmp')),p.BlobSHA)
        if(p.Version===items.filter(x=>x.Name===p.Name).at(-1).Version)
            assert.equal(digest(path.join('扩展',p.Name+'.qm')),p.SourceSHA)
    }
    assert.match(q('验库',registry,'--公钥',pub),/可用版本验测通过/)
    const tutorial=fs.readFileSync('docs/逐笔核账.md','utf8')
    const code=tutorial.match(/```qm\n([\s\S]*?)\n```/)[1]
    const rows=tutorial.match(/```jsonl\n([\s\S]*?)\n```/)[1]
    const dir=temp('核账')
    save('核账/契墨.json',tutorial.match(/```json\n([\s\S]*?)\n```/)[1])
    save('核账/主程序.qm',code)
    const input=save('明细.jsonl',rows)
    q('取包',dir,registry,'流式JSON@1.0.1','--公钥',pub)
    q('锁定',dir)
    q('核包',dir)
    assert.match(q('测试',dir),/退款抵减/)
    assert.match(q('沙箱',dir,'--带入',input,'--','明细.jsonl'),/2 笔，净额 1000分/)
    const damaged=save('损坏.jsonl',rows.slice(0,-1))
    fail('第 2 项','沙箱',dir,'--带入',damaged,'--','损坏.jsonl')
    console.log('通过  从教程取包、核签锁定、分块核账与截断拒绝')
    const changed=temp('修改索引')
    save('修改索引/index.json',fs.readFileSync(registry+'/index.json','utf8')+' ')
    fs.copyFileSync(registry+'/index.qsig',path.join(changed,'index.qsig'))
    fail('E401','逛包',changed,'--公钥',pub)
    const testRepo=temp('入库验测')
    q('入库','扩展/取整.qm','1.0.0',testRepo,'本地测试','--验测')
    const ref=path.join(testRepo,'index.json')
    const original=digest(ref)
    const missing=save('无本包测试.qm','引入 “@取整”\n函数 计算（） → 整数 { 返回 限额（9，1，8） }\n')
    const failing=save('用例失败.qm','测试 “不应通过” { 断言 1 == 2 }\n')
    const ok=save('依赖测试.qm','引入 “@取整”\n测试 “核对依赖” { 断言 限额（9，1，8） == 8 }\n')
    fail('E401','入库',missing,'1.0.0',testRepo,'本地测试','取整@^1.0.0','--验测')
    fail('E401','入库',failing,'1.0.0',testRepo,'本地测试','--验测')
    assert.equal(digest(ref),original)
    assert.equal(fs.readdirSync(testRepo).length,2)
    q('入库',ok,'1.0.0',testRepo,'本地测试','取整@^1.0.0','--验测')
    assert.match(q('验库',testRepo),/验测通过 2/)
    console.log('通过  官方目录验签、归档与源码、包测试门、依赖沙箱和拒绝变更')
}

function taskBudgets(){
    const source=save('观测/分堆.qm',`操作 额度（值：整数） → 整数 {
    若 值 == 0 {
        任务组 子组 {
            发起 下一层 = 额度（1）
            返回 等待（下一层）
        }
    }
    返回 取值（内存统计（），“堆上限字节”，-1）
}
操作 分配数据（） → 整数 {
    令 可变 大串 = “abcd”
    遍历 i 在 范围（0，22） { 大串 = 大串 + 大串 }
    返回 长度（大串）
}
操作 试小堆（） → 文本 需要（时钟） {
    任务组 试验 {
        发起 子工作 = 分配数据（）
        接 量 = 限时等待（子工作，10000） 否则 错 { 返回 错 }
        返回 文本（量）
    }
}
输出（并行度（））
输出（额度（2），额度（0））
输出（JSON（并行执行（[2，3，4]，额度，2）））
输出（试小堆（））
输出（分配数据（））
输出（主动回收（））
输出（JSON（内存统计（）））

`)
    const exe=temp('观测/分堆.exe')
    q('构建',source,exe)
    function withBudget(program,args,task,main='128',jobs='1'){
        const env={...process.env,QIMO_HEAP_MIB:main,QIMO_TASK_HEAP_MIB:task,QIMO_JOBS:jobs}
        const r=spawnSync(program,args,{env,encoding:'utf8',input:'',timeout:40000,windowsHide:true})
        if(r.error)throw r.error
        assert.equal(r.signal,null)
        return r
    }
    function read(r){
        assert.equal(r.status,0,r.stderr+r.stdout)
        return r.stdout.trim().replaceAll('\r\n','\n')
    }
    const MiB=1048576
    function check(log){
        const rows=log.trim().split('\n')
        assert.equal(rows[0],'1')
        assert.equal(rows[1],(128*MiB)+' '+16*MiB)
        assert.deepEqual(JSON.parse(rows[2]),Array(3).fill(16*MiB))
        assert.match(rows[3],/子任务.*E316/)
        assert.equal(rows.at(-3),String(16*MiB))
        const stats=JSON.parse(rows.at(-1))
        assert.equal(stats.任务数,0)
        assert.equal(stats.任务堆上限字节,16*MiB)
        assert.equal(stats.堆上限字节,128*MiB)
        assert.ok(stats.累计分配字节>=stats.峰值字节 && stats.峰值对象数>=stats.对象数)
        assert.ok(stats.累计回收字节>=16*MiB && stats.累计回收字节>=stats.上次释放字节)
        assert.equal(stats.上次释放字节,Number(rows.at(-2)))
        assert.ok(stats.回收后托管字节>0 && stats.回收后托管字节<stats.托管字节)
    }
    check(read(withBudget(exe,[],'16')))
    check(read(withBudget(tool,['运行',source],'16')))
    const trace=temp('观测/分堆.json')
    const report=JSON.parse(read(withBudget(tool,['剖析',source,'--追踪',trace,'--明细','--json'],'16')))
    check(report.stdout)
    assert.equal(report.mainHeapLimitBytes,128*MiB)
    assert.equal(report.taskHeapLimitBytes,16*MiB)
    assert.equal(report.traceDropped,0)
    const spans=JSON.parse(fs.readFileSync(trace,'utf8')).traceEvents
    const gc=spans.filter(e=>e.cat==='qimo.gc')
    assert.equal(gc.length,report.gcCycles)
    assert.ok(report.threads>=5 && gc.some(e=>e.tid!==1))
    assert.equal(gc.reduce((n,e)=>n+e.args.heapBeforeBytes-e.args.heapAfterBytes,0),report.gcReclaimedBytes)
    assert.ok(spans.every(e=>e.args.heapAfterBytes<=(e.tid===1?128:16)*MiB))
    for(const raw of ['','4096']){
        const log=read(withBudget(exe,[],raw,'64'))
        assert.equal(log.split('\n')[1],(64*MiB)+' '+64*MiB)
        assert.equal(log.split('\n')[3],String(16*MiB))
    }
    for(const raw of ['15','99999','1x','-1','1 2','4097']){
        const r=withBudget(exe,[],raw)
        assert.ok(r.status!==0 && /QIMO_TASK_HEAP_MIB.*E316/.test(r.stderr),raw)
    }
    const invalid=withBudget(tool,['运行',source],'16','128','9')
    assert.ok(invalid.status!==0 && /QIMO_JOBS.*E302/.test(invalid.stderr+invalid.stdout))
    console.log('通过  默认沙箱、嵌套任务和显式分块的堆上限、超限收取、GC 字节跟踪与非法环境')
}

function checkLive(r) {
    assert.equal(r.format,'QIMOPROF2')
    const h=r.liveHeap
    const sum=(rows,key)=>rows.reduce((s,x)=>s+x[key],0)
    assert.ok(h.cycle<=r.gcCycles && h.heapBytes<=r.peakHeapBytes && h.objects<=r.peakThreadObjects)
    assert.equal(h.objectBytes+h.otherBytes,h.heapBytes)
    assert.equal(sum(h.kinds,'bytes'),h.objectBytes)
    assert.equal(sum(h.kinds,'objects'),h.objects)
    assert.equal(sum(r.rows,'liveBytes')+h.unattributedBytes,h.objectBytes)
    assert.equal(sum(r.rows,'liveObjects')+h.unattributedObjects,h.objects)
    for (const row of r.rows) {
        assert.ok(row.liveBytes<=row.peakLiveBytes && row.liveObjects*80<=row.liveBytes)
        assert.ok(row.objectsAtPeak*80<=row.peakLiveBytes && row.peakLiveBytes<=r.peakHeapBytes)
    }
    if (!r.gcCycles) {
        assert.deepEqual([h.thread,h.cycle,h.heapBytes,h.objects,h.kinds.length],[0,0,0,0,0])
    } else assert.ok(h.thread>=1 && h.thread<=r.threads && h.cycle>=1)
}
function liveHeap() {
    const source=save('观测/留样.qm',`函数 造列（数：整数） → 列表[整数] {
    返回 范围（0，数）
}
操作 留样（数：整数） → 整数 {
    令 原 = 造列（数）
    令 配 = [原，原，原]
    令 文 = “清风🙂甲” + 文本（数）
    令 可变 索：字典[文本] = 字典（）
    遍历 i 在 范围（0，80） { 记入（索，文本（i），文） }
    断言 截取（文，2，1） == “🙂”
    令 临时 = 主动回收（）
    令 第二次 = 主动回收（）
    断言 取值（索，“72”，“”） == 文
    返回 配[0][数-1]+配[2][数-2]
}
任务组 核对 {
    发起 左 = 留样（1001）
    发起 右 = 留样（36001）
    断言 等待（左） == 1999
    断言 等待（右） == 71999
}
输出（留样（5））
`)
    for(const trace of [true,false]){
        const file=temp('观测/留样.json')
        const r=JSON.parse(q('剖析',source,'--存活','--明细',...(trace?['--追踪',file]:[]),'--json'))
        checkLive(r)
        assert.equal(r.stdout,'7\n')
        assert.equal(r.threads,3)
        assert.ok(r.gcCycles>=6)
        const h=r.liveHeap
        assert.ok(h.thread>1)
        assert.ok(h.kinds.some(x=>x.kind==='字典' && x.bytes>1000))
        assert.ok(h.kinds.some(x=>x.kind==='文本' && x.objects>=80))
        assert.ok(h.kinds.some(x=>x.kind==='列表与记录' && x.bytes>=36001*8))
        assert.equal(r.rows[0].name,'造列')
        assert.equal(r.rows[0].liveObjects,1,'三份别名只应统计一次')
        assert.equal(r.rows[0].peakLiveBytes,r.rows[0].liveBytes)
        assert.ok(r.rows[0].liveBytes>=36001*8 && r.rows[0].liveBytes<36001*16+128)
        assert.ok(r.rows.every((x,i,a)=>i===0||a[i-1].liveBytes>=x.liveBytes))
        if(trace) {
            const events=JSON.parse(fs.readFileSync(file,'utf8')).traceEvents.filter(e=>e.cat==='qimo.gc')
            assert.equal(events.length,r.gcCycles)
            assert.equal(h.heapBytes,Math.max(...events.map(e=>e.args.heapAfterBytes)))
            const chosen=events.filter(e=>e.tid===h.thread)[h.cycle-1]
            assert.equal(chosen.args.heapAfterBytes,h.heapBytes)
            assert.equal(chosen.args.objectsAfter,h.objects)
        }
    }
    const none=save('观测/未回收.qm','输出（42）\n')
    const r=JSON.parse(q('剖析',none,'--存活','--json'))
    checkLive(r)
    assert.equal(r.gcCycles,0)
    assert.match(q('剖析',none,'--存活'),/没有发生回收/)
    fail('E319','剖析',source,'--存活','--分配')
    fail('E319','剖析',source,'--分配','--存活')
    fail('E319','剖析',source,'--存活','--存活')
    console.log('通过  按创建函数与对象类型核对单次堆快照、共享计数、多线程、无回收和追踪交叉验证')
}
function observation() {
    const source=save('观测/样例.qm',`操作 计算（数：整数） → 整数 { 返回 数 + 1 }
操作 令其回收（） → 整数 {
    令 可变 累计 = 0
    遍历 i 在 范围（0，9000） {
        若 i % 300 == 0 { 令 已回收 = 主动回收（） }
        累计 = 累计 + 计算（i）
    }
    返回 累计
}
接 写过 = 写诊断（“用户提示”） 否则 错 { 终止（错） }
输出（令其回收（））
测试 “测分流” {
    接 标记 = 写诊断（“测到”） 否则 错 { 终止（错） }
    断言 计算（9） == 10
}
`)
    const file=temp('观测/调用.json'),prom=temp('观测/计数.prom'),info=temp('观测/覆盖.info')
    const r=JSON.parse(q('剖析',source,'--追踪',file,'--指标',prom,'--明细','--json'))
    assert.equal(r.stdout,'40504500\n')
    assert.equal(r.stderr,'用户提示')
    assert.equal(r.rows.find(x=>x.name==='计算').calls,9000)
    assert.ok(r.gcCycles>=30 && r.maxGcNs>=0 && r.gcNs>=r.maxGcNs)
    const {traceEvents,dropped}=JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(r.traceCaptured,8192)
    assert.equal(traceEvents.length,r.traceCaptured)
    assert.equal(dropped,r.traceDropped)
    assert.equal(dropped+r.traceCaptured,r.gcCycles+r.rows.reduce((n,row)=>n+row.calls,0))
    assert.ok(traceEvents.some(e=>e.cat==='qimo.gc'))
    let t=0
    for(const e of traceEvents){
        assert.ok(e.ts>=t && e.dur>=0 && e.ts+e.dur<=r.elapsedNs/1000+0.001)
        assert.ok(e.tid===1&&e.pid===1&&e.ph==='X'&&Number.isInteger(e.args.depth))
        const {heapBeforeBytes:a,heapAfterBytes:b,objectsAfter:c}=e.args
        assert.ok([a,b,c].every(n=>Number.isSafeInteger(n)&&n>=0))
        assert.ok(a<=r.peakHeapBytes && b<=r.peakHeapBytes && c<=r.peakThreadObjects)
        if(e.cat==='qimo.gc')assert.ok(a>=b)
        t=e.ts
    }
    const data=fs.readFileSync(prom,'utf8')
    const gauges=Object.fromEntries(data.trim().split('\n').filter(line=>!line.startsWith('#')).map(line=>line.split(' ')))
    assert.equal(Object.keys(gauges).length,17)
    checkLive(r)
    assert.equal(Number(gauges.qimo_live_heap_bytes),r.liveHeap.heapBytes)
    assert.equal(Number(gauges.qimo_live_object_bytes),r.liveHeap.objectBytes)
    assert.equal(Number(gauges.qimo_live_objects),r.liveHeap.objects)
    assert.equal(r.gcMillis,Math.trunc(r.gcNs/1e6))
    assert.equal(r.maxGcMillis,Math.trunc(r.maxGcNs/1e6))
    assert.ok(r.allocatedBytes>=r.directBytes && r.gcReclaimedBytes<=r.allocatedBytes)
    for(const [key,field] of Object.entries({
        allocated_bytes:'allocatedBytes',gc_reclaimed_bytes:'gcReclaimedBytes',
        peak_thread_objects:'peakThreadObjects',main_heap_limit_bytes:'mainHeapLimitBytes',task_heap_limit_bytes:'taskHeapLimitBytes'
    }))assert.equal(Number(gauges['qimo_'+key]),r[field])
    assert.equal(Number(gauges.qimo_trace_dropped),dropped)
    assert.equal(Number(gauges.qimo_gc_cycles),r.gcCycles)
    assert.equal(Number(gauges.qimo_gc_pause_seconds),r.gcNs/1e9)
    assert.ok(data.endsWith('\n'))
    const parallel=temp('观测/多线程.json')
    const p=JSON.parse(q('剖析','示例/两路加工.qm','--测试','--明细','--追踪',parallel,'--json'))
    const events=JSON.parse(fs.readFileSync(parallel,'utf8')).traceEvents
    assert.ok(p.threads>1)
    assert.equal(new Set(events.map(e=>e.tid)).size,p.threads)
    assert.equal(p.traceDropped,0)
    assert.ok(events.some(e=>e.name==='加工' && e.args.location.includes('两路加工.qm')))
    const pure=JSON.parse(q('剖析',source,'--json'))
    assert.equal(pure.traceCaptured+pure.traceDropped,0)
    assert.ok(pure.gcCycles>=30)
    const c=JSON.parse(q('覆盖',source,'--lcov',info,'--json'))
    assert.ok(c.tests.log.includes('测到'))
    const lcov=fs.readFileSync(info,'utf8')
    assert.match(lcov,/TN:qimo\nSF:样例\.qm\nDA:1,1\nDA:3,0\n/)
    assert.ok(lcov.endsWith('LF:6\nLH:1\nend_of_record\n'))
    const existing=digest(info)
    fail('E318','覆盖',source,'--lcov',info)
    assert.equal(digest(info),existing)
    fail('E319','剖析',source,'--追踪',info,'--指标',info)
    const full=temp('观测/完整.info')
    q('覆盖','示例/小书房','--全判表','--至少','100','--lcov',full)
    assert.equal(fs.readFileSync(full,'utf8').match(/end_of_record/g).length,2)
    console.log('通过  线程与回收时间线、追踪容量、指标换算、诊断分流、覆盖位置和 LCOV')
}


function behavior(){
    const original=save('行为/合同.qm','函数 复述（原：文本） → 文本 { 返回 原 }\n输出（复述（参数（）[0]））\n测试 “不改变内容” { 断言 复述（“a”） == “a” }\n')
    const cases=save('行为/样本.json',JSON.stringify([{name:'带空格',args:['书名 🙂']},{name:'原样传参',args:['--受信']}]))
    const snap=temp('行为/冻结.json')
    q('接口快照',original,snap,'--行为',cases)
    const doc=JSON.parse(fs.readFileSync(snap,'utf8'))
    assert.equal(doc.Format,3)
    assert.deepEqual(doc.Examples.map(x=>x.stdout),['书名 🙂\n','--受信\n'])
    assert.match(q('兼容',original,snap,'--行为'),/2 组终端样本/)
    fail('E403','兼容',original,snap)
    fail('E403','巡检',original,'--基线',snap)
    assert.equal(JSON.parse(q('巡检',original,'--基线',snap,'--测试','--json')).ok,true)
    const drift=save('行为/改后.qm',fs.readFileSync(original,'utf8').replace('返回 原','返回 原 + “!”'))
    fail('E403','兼容',drift,snap,'--行为')
    fail('E305','接口快照','示例/借墨',temp('行为/禁止.json'),'--行为',cases)
    assert.ok(!fs.existsSync(temp('行为/禁止.json')))
    const first=save('行为/原.qm',fs.readFileSync('示例/小书房/原案.qm'))
    const file=temp('行为/表.json')
    q('接口快照',first,file,'--行为')
    const content=fs.readFileSync(file,'utf8')
    assert.ok(!content.includes(work)&&!content.includes('原.qm'))
    const copy=save('行为/同表.qm',fs.readFileSync(first))
    fs.unlinkSync(first)
    assert.match(q('兼容',copy,file,'--行为'),/1 张表/)
    fail('E403','兼容','示例/小书房/借期.qm',file,'--行为')
    const rule=JSON.parse(content)
    fail('E403','兼容',copy,save('行为/降级.json',JSON.stringify({...rule,Format:2})))
    fail('E403','兼容',copy,save('行为/漏表.json',JSON.stringify({...rule,Rules:[],Examples:doc.Examples})),'--行为')
    rule.Rules[0].规则行[0].区.pop()
    const broken=save('行为/坏表.json',JSON.stringify(rule))
    fail('E403','兼容',copy,broken,'--行为')
    console.log('通过  自含规则基线、声明不变的输出变化、沙箱重放、快照缺损与拒绝降级')
}


function defaultIsolation(){
    const target=temp('默认隔离.txt')
    const isolated=save('默认隔离.qm','接 成 = 试建（“默认隔离.txt”，“只留在盒内”） 否则 错 { 终止（错） }\n输出（读取（“默认隔离.txt”））\n')
    const result=spawnSync(tool,['运行',isolated,'--','--受信'],{cwd:work,encoding:'utf8',timeout:30000,windowsHide:true})
    assert.equal(result.status,0,result.stderr)
    assert.equal(result.stdout.trim(),'只留在盒内')
    assert.ok(!fs.existsSync(target))
    fail('E305','运行','示例/借墨')
    fail('E305','测试','示例/回声.qm')
    fail('E305','巡检','示例/回声.qm','--测试')
    fail('E305','剖析','示例/回声.qm','--测试')
    fail('E305','覆盖','示例/回声.qm')
    fail('E305','验收','示例/回声.qm',temp('隔离拒绝.exe'))
    assert.ok(!fs.existsSync(temp('隔离拒绝.exe')))
    assert.match(q('测试','--受信','示例/回声.qm'),/测试完成/)
    const stderr=save('错误流.qm','接 完 = 写诊断（“说明”） 否则 错 { 终止（错） }\n输出（“数据”）\n')
    const io=spawnSync(tool,['运行',stderr],{encoding:'utf8',timeout:30000,windowsHide:true})
    assert.equal(io.status,0,io.stderr)
    assert.equal(io.stdout.trim(),'数据')
    assert.equal(io.stderr,'说明')
    console.log('通过  默认沙箱、显式受信、程序参数隔离、拒绝越权与独立诊断流')
}

function debug() {
    for (const dir of ['甲', '乙']) {
        save('调试/' + dir + '/同名.qm', '函数 计算（数：整数） → 整数 {\n    返回 数 + 1\n}\n')
    }
    save('调试/主程序.qm', '引入 “甲/同名.qm” 为 甲\n引入 “乙/同名.qm” 为 乙\n输出（甲.计算（10），乙.计算（20））\n')
    const cmd = ['调试', temp('调试'), '--断点']
    fail('E314', ...cmd, '同名.qm:2')
    fail('E314', ...cmd, '乙/同名.qm:10')
    const log = run(tool, [...cmd, '乙/同名.qm:2'], '查看 数\n栈\n继续\n')
    for (const word of ['乙/同名.qm:2', '数：整数 = 20', '主程序.qm:3', '11 21']) assert.ok(log.includes(word), log)
    console.log('通过  断点消歧、局部变量与调用栈')
}

function languageServer() {
    const frames = []
    const send = (method, params, id) => {
        const raw = JSON.stringify({jsonrpc:'2.0', method, params, id})
        frames.push('Content-Length: ' + Buffer.byteLength(raw) + '\r\n\r\n' + raw)
    }
    const uri = pathToFileURL(temp('编辑文稿.qm')).href
    const text = '函数 求值（） → 整数 {\r\n    令 词 = “🙂}” # {\r\n    返回 2\r\n}\r\n'
    const change = (version, contentChanges) => send('textDocument/didChange', {textDocument:{uri, version}, contentChanges})
    const edit = (line, from, to, text) => ({range:{start:{line,character:from},end:{line,character:to}},text})
    send('initialize', {capabilities:{}}, 1)
    send('initialized', {})
    send('textDocument/didOpen', {textDocument:{uri, languageId:'qimo',version:1,text}})
    const other = pathToFileURL(temp('第二份文稿.qm')).href
    send('textDocument/didOpen', {textDocument:{uri:other, languageId:'qimo',version:11,text:text.replace('求值','求和')}})
    send('workspace/symbol', {query:'求'}, 2)
    send('textDocument/didClose',{textDocument:{uri:other}})
    send('textDocument/foldingRange', {textDocument:{uri}}, 3)
    const at = text.split('\r\n')[1].indexOf('🙂')
    change(2,[edit(1,at+1,at+1,'a')])
    change(3,[{text},edit(1,at,at+2,'字'),edit(0,3,5,'新名')])
    send('workspace/symbol',{query:'新名'},4)
    change(4,[edit(22,0,0,'#')])
    change(5,[{text:'函数 错行（） → 整数 { 返回 丢失 }'}])
    send('workspace/symbol',{query:'新名'},5)
    change(6,[{text}])
    send('textDocument/didClose',{textDocument:{uri}})
    send('workspace/symbol',{query:''},6)
    send('shutdown',{},7)
    send('exit',{})
    const r = spawnSync(tool, ['语言服务','--en'], {input:frames.join(''), timeout:30000,windowsHide:true})
    assert.equal(r.status,0,String(r.stderr))
    let data = r.stdout
    const replies = new Map(), diagnostics = new Map()
    while (data.length) {
        const end = data.indexOf('\r\n\r\n')
        assert.ok(end > 0)
        const n = Number(data.subarray(0,end).toString().match(/Content-Length:\s*(\d+)/i)[1])
        const msg = JSON.parse(data.subarray(end+4,end+4+n))
        data = data.subarray(end+4+n)
        assert.ok(!msg.error,JSON.stringify(msg))
        if ('id' in msg) replies.set(msg.id,msg.result)
        else if (msg.method === 'textDocument/publishDiagnostics') diagnostics.set(msg.params.version,msg.params.diagnostics)
    }
    for (const version of [2,4]) {
        assert.equal(diagnostics.get(version)[0].code, 'E321')
        assert.match(diagnostics.get(version)[0].message,/Language service protocol error/)
    }
    assert.equal(diagnostics.get(5)[0].code,'E107')
    assert.match(diagnostics.get(5)[0].message,/Type, binding or argument mismatch/)
    for (const version of [1,3,6]) assert.deepEqual(diagnostics.get(version),[])
    for (const version of [2,4,5]) assert.ok(diagnostics.get(version)?.length, '应当报告错误的版本 ' + version)
    assert.ok(replies.get(1).capabilities.workspaceSymbolProvider)
    assert.deepEqual(replies.get(2).map(item => item.name).sort(), ['求值','求和'].sort())
    assert.equal(replies.get(2).find(item => item.name === '求和').location.uri,other)
    assert.deepEqual(replies.get(3),[{startLine:0,endLine:2}])
    assert.equal(replies.get(4)[0].name,'新名')
    assert.deepEqual(replies.get(5),[])
    assert.deepEqual(replies.get(6),[])
    assert.equal(replies.get(7),null)
    console.log('通过  语言服务、UTF-16、CRLF、折叠、符号与错误恢复')
}

function workspaceService() {
    const frames = []
    const send = (method, params, id) => {
        const raw = JSON.stringify({jsonrpc:'2.0', method, params, id})
        frames.push('Content-Length: ' + Buffer.byteLength(raw) + '\r\n\r\n' + raw)
    }
    const asURI = f => pathToFileURL(temp(f)).href
    const src = '函数 扣除（数：整数） → 整数 { 返回 数-1 }\r\n函数 已有（） → 整数 { 返回 扣除（1） }\r\n'
    const client = '引入 “运算.qm” 为 甲\r\n输出（“🙂扣除” + 文本（甲.扣除（10））） # 扣除\r\n'
    save('甲项目/运算.qm',src.replaceAll('扣除','之前'))
    save('甲项目/调用.qm',client)
    save('乙项目/运算.qm',src+'函数 乙项目独有（） → 整数 { 返回 0 }\n')
    const a = {name:'甲项目',uri:asURI('甲项目')}, b = {name:'乙项目',uri:asURI('乙项目')}
    const uri = asURI('甲项目/运算.qm')
    const caller = asURI('甲项目/调用.qm')
    const at = {textDocument:{uri}, position:{line:0,character:3}}
    send('initialize', {capabilities:{},workspaceFolders:[a]},1)
    send('initialized',{})
    send('textDocument/didOpen',{textDocument:{uri,languageId:'qimo',version:1,text:src}})
    send('workspace/symbol',{query:'之前'},2)
    send('workspace/didChangeWorkspaceFolders',{event:{added:[b],removed:[]}})
    send('workspace/symbol',{query:'扣除'},3)
    send('workspace/symbol',{query:'乙项目独有'},4)
    send('textDocument/prepareRename',at,5)
    send('textDocument/rename',{...at,newName:'减少'},6)
    send('textDocument/rename',{...at,newName:'已有'},7)
    send('textDocument/rename',{...at,newName:'新名 ）'},8)
    send('workspace/didChangeWorkspaceFolders',{event:{added:[],removed:[b]}})
    send('workspace/symbol',{query:'乙项目独有'},9)
    const change = (version, contentChanges) => send('textDocument/didChange', {textDocument:{uri,version},contentChanges})
    change(2,[{range:{start:{line:8,character:1},end:{line:8,character:2}},text:' '}])
    change(3,[{range:{start:{line:0,character:0},end:{line:0,character:0}},text:' '}])
    send('textDocument/rename',{...at,newName:'减少'},10)
    change(4,[{text:src}])
    send('textDocument/prepareRename',at,11)
    send('shutdown',{},12)
    send('exit',{})
    const r = spawnSync(tool, ['语言服务'], {input:frames.join(''), timeout:30000, windowsHide:true})
    assert.equal(r.status,0,String(r.stderr))
    let data = r.stdout
    const replies = new Map()
    while (data.length) {
        const end = data.indexOf('\r\n\r\n')
        assert.ok(end > 0)
        const n = Number(data.subarray(0,end).toString().match(/Content-Length:\s*(\d+)/i)[1])
        const msg = JSON.parse(data.subarray(end+4,end+4+n))
        data = data.subarray(end+4+n)
        if ('id' in msg) replies.set(msg.id,msg.error || msg.result)
    }
    assert.equal(replies.get(1).capabilities.textDocumentSync.change,2)
    assert.deepEqual(replies.get(2),[])
    assert.equal(replies.get(3).length,2)
    assert.equal(replies.get(4)[0].location.uri,asURI('乙项目/运算.qm'))
    const decl = {start:{line:0,character:3},end:{line:0,character:5}}
    assert.deepEqual(replies.get(5),decl)
    const edits = replies.get(6).changes
    assert.deepEqual(Object.keys(edits).sort(),[uri,caller].sort())
    assert.equal(edits[uri].length,2)
    const i = client.split('\r\n')[1].lastIndexOf('扣除（')
    assert.deepEqual(edits[caller],[{range:{start:{line:1,character:i},end:{line:1,character:i+2}},newText:'减少'}])
    for (const id of [7,8]) assert.equal(replies.get(id).code,-32602)
    assert.deepEqual(replies.get(9),[])
    assert.equal(replies.get(10).code,-32801)
    assert.deepEqual(replies.get(11),decl)
    assert.equal(fs.readFileSync(temp('甲项目/调用.qm'),'utf8'),client)
    console.log('通过  增量同步、多根工作区、跨模块重命名、冲突拒绝与失步恢复')
}

async function adapter(trusted = false) {
    const program = path.resolve('docs/借书.qm')
    const child = spawn(tool, ['调试协议',...(trusted ? ['--受信'] : [])],{windowsHide:true})
    const exited = new Promise(resolve=>child.on('exit', resolve))
    const timeout = setTimeout(()=>child.kill(), 30000)
    let data = Buffer.alloc(0), seq = 0, last = 0, errors = '', output = ''
    const packets = []
    let wake = null
    child.stderr.on('data', x=>errors += x)
    child.stdout.on('data',chunk => {
        data = Buffer.concat([data,chunk])
        while (data.includes('\r\n\r\n')) {
            const end = data.indexOf('\r\n\r\n')
            const n = Number(data.subarray(0,end).toString().match(/Content-Length:\s*(\d+)/i)[1])
            if (data.length < end+4+n) break
            const p = JSON.parse(data.subarray(end+4,end+4+n))
            data = data.subarray(end+4+n)
            assert.equal(p.seq,++last)
            if (p.event === 'output') output += p.body.output
            packets.push(p)
            if (wake) wake()
        }
    })
    child.once('close',()=> { if (wake) wake() })
    async function take(is) {
        while (true) {
            const i = packets.findIndex(is)
            if (i >= 0) return packets.splice(i,1)[0]
            if (child.exitCode !== null || child.signalCode) throw new Error('调试器提前退出 '+errors+output)
            await new Promise(resolve => wake = resolve)
            wake = null
        }
    }
    const event = name => take(p=>p.event===name).then(p=>p.body)
    const ask = async (command, args = {}, reject = false) => {
        const raw = JSON.stringify({seq:++seq,type:'request',command,arguments:args})
        child.stdin.write('Content-Length: '+Buffer.byteLength(raw)+'\r\n\r\n'+raw)
        const r = await take(p=>p.request_seq===seq)
        assert.equal(r.success,!reject,JSON.stringify(r))
        return r.body
    }
    try {
        await ask('initialize',{adapterID:'qimo'})
        await ask('launch',{program})
        await event('initialized')
        await ask('setBreakpoints',{source:{path:program},breakpoints:[{line:7}]})
        await ask('configurationDone')
        assert.equal((await event('stopped')).reason,'breakpoint')
        assert.equal((await event('breakpoint')).breakpoint.verified,true)
        assert.equal((await ask('threads')).threads[0].id,1)
        const frames = (await ask('stackTrace',{threadId:1})).stackFrames
        assert.deepEqual(frames.map(f=>f.line),[7,10])
        assert.equal(frames[0].name,'借出')
        const locals = async frameId => {
            const scopes = await ask('scopes',{frameId})
            const variablesReference = scopes.scopes[0].variablesReference
            return (await ask('variables',{variablesReference})).variables
        }
        await locals(frames[1].id)
        const values = await locals(frames[0].id)
        assert.equal(values.find(v=>v.name==='借阅').value,'3册')
        assert.equal(values.find(v=>v.name==='库存').value,'10册')
        await ask('continue',{threadId:1})
        assert.equal((await event('exited')).exitCode,0)
        await event('terminated')
        assert.equal(await exited,0)
        assert.ok(output.includes('7册'),output)
        console.log('通过  DAP 断点、栈帧切换、变量与继续'+(trusted?'（受信模式）':'（AppContainer）'))
    } finally {
        clearTimeout(timeout)
        if (child.exitCode===null) child.kill()
        await exited
    }
}

function targets() {
    const cases = ['docs/借书.qm', '示例/小书房', '示例/整单出借.qm', '示例/批次核对.qm',
        '示例/中文处理.qm', '示例/精确计费.qm', '扩展/流式JSON.qm', '示例/算法/两数之和.qm',
        '示例/算法/最长无重复.qm', '示例/算法/括号匹配.qm', '扩展/有序查找.qm']
    const runner = "const {WASI}=require('node:wasi');const w=new WASI({version:'preview1'});" +
        "const mod=new WebAssembly.Module(require('node:fs').readFileSync(process.argv[1]));" +
        "process.exitCode=w.start(new WebAssembly.Instance(mod,{wasi_snapshot_preview1:w.wasiImport}))"
    for (const [i,src] of cases.entries()) {
        for (const test of [false,true]) {
            const file = temp('程序' + i + test + '.wasm')
            const native = test ? q('测试',src).replace(/\s*测试完成$/, '') : q('运行',src)
            q('网编',src,file,...(test ? ['--测试'] : []))
            const actual = run(process.execPath, ['--no-warnings','-e',runner,file])
            assert.equal(actual,native,src + ' 跨目标输出不同\n' + actual + '\n' + native)
        }
    }
    for(const src of ['工具/生成码表.qm','示例/进货核对.qm','示例/销售汇总.qm']){
        const file=temp(path.basename(src)+'.wasm')
        q('网编',src,file,'--测试')
        const output=run(process.execPath,['--no-warnings','-e',runner,file])
        assert.equal(output,q('测试',src).replace(/\s*测试完成$/, ''),src)
    }
    fail('E305','网编','示例/借墨',temp('不可网编.wasm'))
    assert.ok(!fs.existsSync(temp('不可网编.wasm')))
    console.log('通过 ',cases.length*2+3,'对原生与 WASI 实际输出、桌面专属权限拒绝')
}

function delivery() {
    assert.match(fail('E301','测试','示例/反例.qm'),/重放/)
    assert.match(q('巡检','示例/小书房','--严查','--托管','--严约','示例/小书房/借期.qmc','--沙箱'),/沙箱测试通过/)
    assert.match(q('覆盖','示例/小书房','--全判表','--至少','100','--沙箱'),/100%/)
    const pkg = temp('借墨.zip')
    q('打包','示例/借墨',pkg,'--窗口','--严查')
    assert.match(q('核卷',pkg,'--源码','示例/借墨'),/核卷通过/)
    const report = q('变更','示例/小书房/原案.qm','示例/小书房','借期','--明细','示例/小书房/借阅.csv','--严约','示例/小书房/借期.qmc')
    assert.ok(report.includes('J002') && report.includes('结果变化 1 条'),report)
    console.log('通过  契约反例、沙箱、判表覆盖、约定变更与打包核卷')
}

function differential() {
    const source = fs.readFileSync('示例/算法/最长无重复.qm','utf8').split('\n输出（')[0]
    const inputs = ['']
    for (let i = 0; i < inputs.length; i++) {
        if ([...inputs[i]].length < 6) for (const ch of ['a','契','🙂']) inputs.push(inputs[i]+ch)
    }
    const checks = inputs.map(input => {
        const chars = [...input]
        let best = 0
        for (let i = 0; i < chars.length; i++) {
            for (let j = i+1; j <= chars.length; j++) {
                if (new Set(chars.slice(i,j)).size === j-i) best = Math.max(best,j-i)
            }
        }
        return '断言 最长无重复（“' + input + '”） == ' + best
    })
    const cases = []
    for (let i = 0; i < checks.length; i += 64) {
        cases.push('测试 “穷举' + i + '” {\n' + checks.slice(i,i+64).join('\n') + '\n}')
    }
    const log = q('测试',save('差分.qm',source+'\n'+cases.join('\n')))
    assert.equal((log.match(/通过\s+穷举/g)||[]).length,cases.length)
    console.log('通过  滑动窗口与穷举子串对照',inputs.length)
}

function samples() {
    const entries = []
    for (const f of fs.readdirSync('示例')) {
        const file = path.join('示例',f)
        if (f.endsWith('.qm') || fs.existsSync(path.join(file,'契墨.json'))) entries.push(file)
        if (['算法','规则审稿'].includes(f)) {
            for (const sub of fs.readdirSync(file)) if (sub.endsWith('.qm')) entries.push(path.join(file,sub))
        }
    }
    entries.push(path.join('docs','借书.qm'))
    for (const file of fs.readdirSync('扩展')) if (file.endsWith('.qm')) entries.push(path.join('扩展',file))
    assert.ok(entries.length >= 62)
    let tested = 0
    for (const [i,src] of entries.entries()) {
        const exe = temp('样例' + i + '.exe')
        q('检查',src)
        q('构建',src,exe)
        assert.ok(fs.statSync(exe).size > 0)
        if (src.includes('规则审稿') || src.endsWith('反例.qm')) continue
        // 仅四个已审阅的示例测试需要网络权限或清理自建文件，其余默认隔离。
        const local = ['回声.qm','异步回声.qm','日常库.qm','网页.qm'].includes(path.basename(src))
        assert.match(q('测试',...(local?['--受信']:[]),src),/测试完成/)
        tested++
    }
    console.log('通过  文档、示例和扩展构建',entries.length,'正常测试',tested)
}

async function incremental(count,inline = false) {
    const dest = file => temp((inline ? '内联' : '') + file)
    const folder = temp(inline ? '内联 项目' : '增量 项目')
    const main = []
    const perFile = 10
    function moduleText(i,delta) {
        let code = ''
        for (let j = 0; j < perFile; ++j) {
            const index = i*perFile+j
            code += '函数 算' + index + '（值：整数） → 整数 {\n    ' + (inline ? '返回 值 + ' + (index+delta) : '令 项 = [值，' + (index+delta) + ']\n    返回 项[0] + 项[1]') + '\n}\n'
        }
        save(path.basename(folder) + '/库' + i + '.qm',code)
    }
    for (let i = 0; i < count; ++i) {
        moduleText(i,0)
        main.push('引入 “库' + i + '.qm”')
    }
    main.push('令 可变 总额 = 0')
    const n = count * perFile
    for (let i = 0; i < n; ++i) main.push('总额 = 总额 + 算' + i + '（1）')
    main.push('输出（总额）')
    save(path.basename(folder) + '/主程序.qm',main.join('\n') + '\n')
    const opts = ['连编',folder,'--json']
    const child = spawn(tool, opts, {windowsHide:true,timeout:180000,stdio:['pipe','pipe','inherit']})
    const exited = new Promise((resolve,reject) => {
        child.on('close',resolve)
        child.on('error',reject)
    })
    const responses = createInterface({input:child.stdout})[Symbol.asyncIterator]()
    async function request(line) {
        child.stdin.write(line + '\n')
        const reply = await responses.next()
        assert.ok(!reply.done,line)
        const log = JSON.parse(reply.value)
        assert.ok(log.ok,JSON.stringify(log))
        return log
    }
    try {
        const original = await request('构建 ' + dest('首次.exe'))
        const repeat = await request('检查')
        assert.ok(repeat.sameInputs && repeat.compiled === 0)
        assert.equal(run(dest('首次.exe'),[]),String(n*(n+1)/2))
        moduleText(count-1,1)
        const changed = await request('构建 ' + dest('修改.exe'))
        assert.ok(!changed.sameInputs && changed.compiled > 0 && (inline || changed.reused > 0),JSON.stringify(changed))
        assert.notEqual(original.sha256,changed.sha256)
        assert.equal(run(dest('修改.exe'),[]),String(n*(n+1)/2 + perFile))
        q('构建',folder,dest('独立.exe'))
        assert.equal(digest(dest('独立.exe')),digest(dest('修改.exe')))
        child.stdin.end('退出\n')
        assert.equal(await exited,0)
        console.log('通过  模块',count,'函数',n,'修改后复用',changed.reused,'重编',changed.compiled)
    } finally {
        if (child.exitCode === null) child.kill()
        await exited
    }
    const log = run(tool,opts,'构建 ' + dest('首次.exe') + '\n检查\n退出\n','E320')
    assert.ok(JSON.parse(log.split('\n').at(-1)).ok)
}

async function main() {
    packages()
    packageChecks()
    behavior()
    observation()
    liveHeap()
    taskBudgets()
    defaultIsolation()
    debug()
    languageServer()
    workspaceService()
    await adapter()
    targets()
    differential()
    constantRemainder()
    delivery()
    await incremental(3,true)
    await incremental(mode === '--stress' ? 1000 : 20)
    samples()
}
main().catch(error => { console.error(error); process.exitCode = 1 })
