// 在默认 Windows 沙箱采集真实数据。Go 仅作独立 pprof 读取器，转换器本身不依赖 Go。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {gunzipSync} = require('node:zlib')

const args = process.argv.slice(2)
assert.ok(args.length === 1 || (args.length === 3 && args[1] === '--go'),
    '用法  node 工具/观测验收.cjs qimo.exe [--go go.exe]')
const qimo = path.resolve(args[0]), go = args[2] || 'go'
const script = path.join(__dirname, '观测导出.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-observe-'))
const file = name => path.join(dir, name)
const read = name => fs.readFileSync(file(name), 'utf8')
const save = (name, text) => fs.writeFileSync(file(name), text, {flag: 'wx'})
const json = name => JSON.parse(read(name))
let failed = 0

function run(bin, argv, status = 0) {
    const r = spawnSync(bin, argv, {encoding: 'utf8', windowsHide: true, input: '',
        timeout: 120000, maxBuffer: 20 * 1024 * 1024})
    if (r.error) throw r.error
    assert.equal(r.status, status, argv.join(' ') + '\n' + (r.stderr + r.stdout).slice(0, 500))
    return r.stdout
}
function convert(mode, src, out, status = 0) {
    run(process.execPath, [script, mode, file(src), file(out)], status)
}
function reject(mode, value) {
    const src = '拒绝' + (++failed) + '.json', out = src + '.out'
    save(src, Buffer.isBuffer(value) ? value : JSON.stringify(value))
    convert(mode, src, out, 1)
    assert.ok(!fs.existsSync(file(out)))
}
function observe(id, src, ...flags) {
    const raw = run(qimo, ['剖析', src, '--明细', '--追踪', file(id + '.trace.json'),
        '--指标', file(id + '.prom'), '--json', ...flags])
    save(id + '.json', raw)
    const report = JSON.parse(raw), trace = json(id + '.trace.json')
    assert.equal(trace.traceEvents.length, report.traceCaptured)
    assert.equal(trace.dropped, report.traceDropped)
    const metrics = new Map(read(id + '.prom').trim().split(/\r?\n/u)
        .filter(line => !line.startsWith('#')).map(line => line.split(' ')))
    for (const [key, value] of Object.entries({trace_dropped: trace.dropped, gc_cycles: report.gcCycles,
        allocated_bytes: report.allocatedBytes, live_object_bytes: report.liveHeap.objectBytes})) {
        assert.equal(Number(metrics.get('qimo_' + key)), value)
    }
    return {id, report, trace}
}
function checkTimeline({id, trace, report}) {
    const out = id + '.speedscope.json'
    convert('speedscope', id + '.trace.json', out)
    const {profiles, shared, $schema} = json(out)
    assert.equal($schema, 'https://www.speedscope.app/file-format-schema.json')
    assert.equal(profiles.length, report.threads)
    assert.equal(trace.dropped, 0)
    const tids = new Set(trace.traceEvents.map(e => e.tid))
    for (const p of profiles) {
        assert.equal(p.type, 'evented')
        assert.equal(p.unit, 'nanoseconds')
        assert.equal(p.startValue, 0)
        const tid = Number(p.name.match(/^Qimo 线程 (\d+)$/u)[1])
        assert.ok(tids.delete(tid))
        const spans = trace.traceEvents.filter(e => e.tid === tid)
        assert.equal(p.events.length, 2 * spans.length)
        const stack = []
        let index = 0, at = 0
        for (const event of p.events) {
            assert.ok(event.at >= at)
            at = event.at
            if (event.type === 'O') {
                const span = spans[index++], frame = shared.frames[event.frame]
                assert.equal(at, Math.round(span.ts * 1000))
                assert.equal(stack.length, span.args.depth)
                assert.equal(frame.name, span.cat === 'qimo.gc' ? 'GC (qimo.gc)' : span.name)
                const location = frame.file ? [frame.file, frame.line, frame.col].join(':') : ''
                assert.equal(location, span.args.location)
                stack.push({frame: event.frame, end: at + Math.round(span.dur * 1000)})
            } else {
                assert.equal(event.type, 'C')
                assert.deepEqual(stack.pop(), {frame: event.frame, end: at})
            }
        }
        assert.equal(index, spans.length)
        assert.equal(stack.length, 0)
        assert.equal(p.endValue, at)
    }
    assert.equal(tids.size, 0)
    return out
}
function pprof(out, ...flags) {
    return run(go, ['tool', 'pprof', ...flags, file(out)]).replaceAll('\r\n', '\n')
}
function checkProfile({id, report}) {
    const out = id + '.pb.gz'
    convert('pprof', id + '.json', out)
    const raw = pprof(out, '-raw')
    const lines = raw.split('Samples:\n')[1].split('\nLocations\n')[0].trim().split('\n')
    const live = report.gcCycles > 0
    assert.equal(lines.shift(), 'self_wall/nanoseconds[dflt] calls/count alloc_space/bytes' +
        (live ? ' inuse_space/bytes inuse_objects/count' : ''))
    assert.equal(lines.length, report.rows.length)
    for (const [i, row] of report.rows.entries()) {
        const [values, location] = lines[i].split(':')
        const expected = [row.selfNs, row.calls, row.allocatedBytes]
        if (live) expected.push(row.liveBytes, row.liveObjects)
        assert.deepEqual(values.trim().split(/\s+/u).map(Number), expected)
        assert.equal(location.trim(), String(i + 1))
        const loc = raw.split('\nLocations\n')[1].split('\n')[i].trim()
        assert.ok(loc.startsWith((i + 1) + ': '))
        assert.ok(loc.includes(' ' + row.name + ' ' + (row.location || ':0:0') + ' '), loc)
    }
    if (live) {
        assert.ok(raw.includes('Excluded unattributed bytes: ' + report.liveHeap.unattributedBytes))
        const top = pprof(out, '-top', '-sample_index=inuse_space', '-unit=bytes', '-nodefraction=0')
        assert.ok(top.includes('Type: inuse_space'))
        const total = report.liveHeap.objectBytes - report.liveHeap.unattributedBytes
        assert.ok(top.includes('Total samples = ' + total + 'B'), top)
    } else assert.ok(raw.includes('No GC snapshot.'))
    return out
}

function checkRace() {
    // 两个位置故意不同。第一处有一个四字节字符，验证按 Unicode 码点的列号。
    const prefix = `操作 写入（路：文本） → 布尔 需要（文件） {
    令 值 = “🌊”；接 完 = 试存（路，值） 否则 错 { 返回 假 }
    返回 完
}
操作 读取（路：文本） → 布尔 需要（文件） {
    接 值 = 试读（路） 否则 错 { 返回 假 }
    返回 长度（值） > 0
}
输出（“私有终端内容”）
`
    const name = '访问 样例.qm'
    save(name, prefix + `任务组 本批 {
    发起 甲 = 写入（“业务文件.txt”）
    发起 乙 = 读取（“业务文件.txt”）
    输出（等待（甲），等待（乙））
}
`)
    const raw = run(qimo, ['竞争检查', file(name), '--json'], 1)
    const doc = JSON.parse(raw)
    assert.equal(doc.code, 'E322')
    assert.equal(doc.observed.conflicts, 1)
    save('竞争.json', raw)
    convert('sarif', '竞争.json', '竞争.sarif')
    const sarif = json('竞争.sarif'), run0 = sarif.runs[0]
    assert.equal(sarif.version, '2.1.0')
    assert.equal(run0.columnKind, 'unicodeCodePoints')
    assert.equal(run0.results.length, 1)
    const result = run0.results[0], pair = doc.observed.examples[0]
    assert.equal(result.ruleId, 'E322')
    assert.ok(result.message.text.includes('](1)'))
    assert.equal(result.relatedLocations[0].id, 1)
    for (const [loc, end] of [[result.locations[0], pair.second], [result.relatedLocations[0], pair.first]]) {
        assert.deepEqual(loc.properties, {task: end.task, mode: end.mode})
        assert.equal(loc.physicalLocation.artifactLocation.uri, encodeURIComponent(name))
        const {startLine, startColumn} = loc.physicalLocation.region
        assert.equal([name, startLine, startColumn].join(':'), end.location)
        if (end.mode === 'write') assert.equal(startColumn, 15)
    }
    assert.doesNotMatch(read('竞争.sarif'), /私有终端内容|业务文件|\.txt/u)
    save('顺序.qm', prefix + '输出（写入（“业务文件.txt”），读取（“业务文件.txt”））\n')
    save('顺序.json', run(qimo, ['竞争检查', file('顺序.qm'), '--json']))
    convert('sarif', '顺序.json', '顺序.sarif')
    assert.deepEqual(json('顺序.sarif').runs[0].results, [])

    save('缺记录.qm', '遍历 i 在 范围（0，1025） { 令 查 = 存在（文本（i） + “.txt”） }\n')
    const incomplete = JSON.parse(run(qimo, ['竞争检查', file('缺记录.qm'), '--json'], 1))
    assert.equal(incomplete.code, 'E323')
    assert.equal(incomplete.complete, false)
    reject('sarif', incomplete)
    reject('sarif', {...doc, ok: true})
    const sameTask = structuredClone(doc), readOnly = structuredClone(doc)
    sameTask.observed.examples[0].second.task = pair.first.task
    readOnly.observed.examples[0].first.mode = readOnly.observed.examples[0].second.mode = 'read'
    reject('sarif', sameTask)
    reject('sarif', readOnly)
    for (const location of ['../外部.qm:1:1', 'C:\\外部.qm:1:1', 'https://例子.qm:1:1', '/外部.qm:1:1', '缺行列']) {
        const bad = structuredClone(doc)
        bad.observed.examples[0].first.location = location
        reject('sarif', bad)
    }
    save('多对.qm', prefix + '任务组 本批 {\n遍历 i 在 范围（0，13） { 发起 子 = 写入（“同名.txt”） }\n}\n')
    save('多对.json', run(qimo, ['竞争检查', file('多对.qm'), '--json'], 1))
    const many = json('多对.json')
    assert.equal(many.observed.conflicts, 78)
    convert('sarif', '多对.json', '多对.sarif')
    const limited = json('多对.sarif').runs[0]
    assert.deepEqual(limited.properties, {conflicts: 78, omitted: 14})
    assert.equal(limited.results.length, 64)
    assert.equal(limited.invocations[0].toolExecutionNotifications[0].level, 'warning')
    many.observed.examples.pop()
    reject('sarif', many)
}

try {
    const sample = name => path.resolve(__dirname, '..', '示例', name + '.qm')
    const heap = observe('回收', sample('回收压力'), '--存活')
    assert.ok(heap.report.gcCycles > 0)
    assert.equal(heap.trace.traceEvents.filter(e => e.cat === 'qimo.gc').length, heap.report.gcCycles)
    checkTimeline(heap)
    checkProfile(heap)

    const parallel = observe('并发', sample('两路加工'), '--测试', '--分配')
    assert.ok(parallel.report.threads > 1)
    assert.equal(parallel.report.gcCycles, 0)
    checkTimeline(parallel)
    const flat = checkProfile(parallel)
    assert.ok(pprof(flat, '-top', '-sample_index=calls').includes('加工'))

    save('递归.qm', `操作 计数（数：整数） → 整数 {
    若 数 == 0 { 返回 1 }
    返回 计数（数 - 1） + 1
}
接 写过 = 写诊断（“私有诊断内容”） 否则 错 { 终止（错） }
输出（“私有输出内容”，计数（8））
测试 “递归深度” { 断言 计数（2） == 3 }
`)
    const nested = observe('递归', file('递归.qm'))
    assert.equal(nested.report.rows.find(r => r.name === '计数').calls, 9)
    assert.ok(nested.trace.traceEvents.some(e => e.args.depth >= 9))
    const timeline = checkTimeline(nested), binary = checkProfile(nested)
    assert.ok(nested.report.stdout.includes('私有输出内容') && nested.report.stderr.includes('私有诊断内容'))
    assert.doesNotMatch(read(timeline), /私有/u)
    assert.ok(!gunzipSync(fs.readFileSync(file(binary))).includes('私有'))
    run(qimo, ['覆盖', file('递归.qm'), '--lcov', file('行覆盖.info'), '--json'])
    assert.match(read('行覆盖.info'), /SF:递归\.qm\r?\nDA:2,1\r?\nDA:3,1\r?\nLF:2\r?\nLH:2/u)

    save('超量.qm', `操作 加一（数：整数） → 整数 { 返回 数 + 1 }
令 可变 累计 = 0
遍历 i 在 范围（0，9000） { 累计 = 累计 + 加一（i） }
输出（累计）
`)
    const long = observe('超量', file('超量.qm'))
    assert.ok(long.report.traceDropped > 0 && long.report.traceCaptured === 8192)
    reject('speedscope', long.trace)
    checkProfile(long)

    const span = nested.trace.traceEvents[0]
    const event = (ts, dur, depth) => ({...span, ts, dur, args: {...span.args, depth}})
    // 合成边界值只用于验证编码。相同时间戳和零时长事件不可被补时、吞掉或重新排序。
    const ticks = {traceEvents: [event(0.001, 0.002, 0), event(0.001, 0, 1),
        event(0.001, 0.002, 1), event(0.003, 0, 0)], dropped: 0}
    save('同刻.trace.json', JSON.stringify(ticks))
    checkTimeline({id: '同刻', trace: ticks, report: {threads: 1}})
    // 样例通常都短于 4.3 秒，单独覆盖超过 32 位的 varint。
    const wide = JSON.parse(run(qimo, ['剖析', file('递归.qm'), '--json']))
    assert.equal(wide.traceCaptured + wide.traceDropped, 0)
    assert.equal(wide.detailed, false)
    const delta = 2 ** 36 + 37
    wide.rows[0].selfNs += delta
    wide.rows[0].totalNs += delta
    wide.elapsedNs += delta
    wide.rows[0].allocatedBytes += delta
    wide.directBytes += delta
    wide.allocatedBytes += delta
    save('宽整数.json', JSON.stringify(wide))
    checkProfile({id: '宽整数', report: wide})
    for (const traceEvents of [
        [], [event(0, 1, 1)], [event(0, 1, 0), event(0, 2, 1)],
        [event(0, 2, 0), event(1, 1, 0)], [event(1, 0, 0), event(0, 1, 0)],
        [event(-1, 0, 0)], [event(0, 0.0001, 0)], [{...span, ph: 'B'}],
        [{...span, cat: 'other'}], [{...span, tid: 0}], [event(0, 1e14, 0)]
    ]) reject('speedscope', {traceEvents, dropped: 0})
    const report = heap.report
    reject('pprof', {...report, directBytes: report.directBytes + 1})
    reject('pprof', {...report, traceCaptured: report.traceCaptured + 1})
    reject('pprof', {...report, liveHeap: {...report.liveHeap, objects: report.liveHeap.objects + 1}})
    reject('pprof', {...report, elapsedNs: Number.MAX_SAFE_INTEGER + 1})
    reject('pprof', {...report, rows: []})
    reject('pprof', {...report, rows: Array(65537).fill(null)})
    reject('pprof', Buffer.from([0xff, 0x7b, 0x7d]))
    save('已有', '请保留')
    convert('pprof', '回收.json', '已有', 1)
    assert.equal(read('已有'), '请保留')
    save('超限', '')
    fs.truncateSync(file('超限'), 16 * 1024 * 1024 + 1)
    convert('pprof', '超限', '不可创建', 1)
    assert.ok(!fs.existsSync(file('不可创建')))
    checkRace()
    console.log('通过  实测多线程、递归、GC、截断、pprof 读回、竞争双方、指标与 LCOV，另拒绝 ' + failed + ' 份异常输入')
} finally {
    fs.rmSync(dir, {recursive: true, force: true})
}
