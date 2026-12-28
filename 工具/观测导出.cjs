// 仅读取已有报告，不运行用户程序、不解析源码、不访问网络。
'use strict'
const fs = require('node:fs')
const {gzipSync} = require('node:zlib')
const {TextDecoder} = require('node:util')

const help = '用法  node 工具/观测导出.cjs speedscope|pprof|sarif 输入.json 全新输出路径'
const maxBytes = 16 * 1024 * 1024
function check(ok, message) {
    if (!ok) throw new Error(message)
}
function record(v) {
    check(v !== null && typeof v === 'object' && !Array.isArray(v), '缺少报告记录')
    return v
}
function list(v, min, max) {
    check(Array.isArray(v) && v.length >= min && v.length <= max, '记录条数不符或超出上限')
    return v
}
function count(n, min = 0, max = Number.MAX_SAFE_INTEGER) {
    check(Number.isSafeInteger(n) && n >= min && n <= max, '计数、位置或时间越界')
    return n
}
function label(s) {
    check(typeof s === 'string' && s.length > 0 && s.length <= 4096 &&
        !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(s), '符号或位置格式不符')
    return s
}
function position(location) {
    if (location === '') return {}
    // 从末尾提取行列，保留文件名中原有的冒号。
    const m = /^(.+):([1-9]\d*):([1-9]\d*)$/u.exec(label(location))
    check(m, '源码位置需要文件、行和列')
    return {file: m[1], line: count(Number(m[2]), 1), col: count(Number(m[3]), 1)}
}
function read(file) {
    check(fs.statSync(file).isFile(), '输入须为普通文件')
    const fd = fs.openSync(file, 'r')
    let data
    try {
        const stat = fs.fstatSync(fd)
        check(stat.isFile() && stat.size > 0 && stat.size <= maxBytes, '输入须为 1 至 16777216 字节的普通文件')
        data = Buffer.alloc(stat.size)
        for (let n = 0; n < data.length;) {
            const got = fs.readSync(fd, data, n, data.length - n)
            check(got > 0, '读取期间报告大小改变')
            n += got
        }
        check(fs.fstatSync(fd).size === data.length, '读取期间报告大小改变')
    } finally {
        fs.closeSync(fd)
    }
    let doc
    try {
        doc = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data))
    } catch {
        // JSON.parse 的异常可能包含用户程序的输出片段。
        throw new Error('输入须为 UTF-8 JSON')
    }
    return record(doc)
}
function json(value) {
    return JSON.stringify(value) + '\n'
}

// 契墨以整数纳秒计时，再以微秒写入 Chrome Trace Event。只纠正浮点表示的舍入误差。
function nanos(us) {
    check(Number.isFinite(us) && us >= 0, '无效的追踪时间')
    const n = us * 1000
    check(Math.abs(n - Math.round(n)) <= Number.EPSILON * n, '追踪时间细于纳秒')
    return count(Math.round(n))
}
function speedscope(doc) {
    check(doc.dropped === 0, '需完整追踪且 dropped 为 0，请缩小输入或改用 pprof')
    const threads = new Map(), frames = [], ids = new Map()
    let previous = 0
    for (const e of list(doc.traceEvents, 1, 8192)) {
        record(e)
        const gc = e.cat === 'qimo.gc'
        check(e.ph === 'X' && e.pid === 1 && (gc || e.cat === 'qimo.call'), '仅支持契墨调用和 GC 完成事件')
        const tid = count(e.tid, 1), args = record(e.args)
        const depth = count(args.depth, 0, 1000)
        const start = nanos(e.ts), end = count(start + nanos(e.dur))
        check(start >= previous, '事件起始时间未排序')
        previous = start
        const before = count(args.heapBeforeBytes), after = count(args.heapAfterBytes)
        count(args.objectsAfter)
        check(!gc || (e.name === 'GC' && args.location === '' && before >= after), 'GC 记录不符')
        const frame = {name: gc ? 'GC (qimo.gc)' : label(e.name), ...position(args.location)}
        const key = JSON.stringify(frame)
        if (!ids.has(key)) ids.set(key, frames.push(frame) - 1)
        if (!threads.has(tid)) threads.set(tid, [])
        threads.get(tid).push({start, end, depth, gc, frame: ids.get(key)})
    }

    const profiles = []
    for (const [tid, spans] of threads) {
        const stack = [], events = []
        function close() {
            const s = stack.pop()
            events.push({type: 'C', frame: s.frame, at: s.end})
        }
        for (const s of spans) {
            while (stack.length > s.depth) {
                check(stack.at(-1).end <= s.start, '同层追踪事件重叠')
                close()
            }
            check(stack.length === s.depth, '追踪缺少外层事件')
            const parent = stack.at(-1)
            check(!parent || (!parent.gc && s.end <= parent.end), '追踪嵌套与时间不符')
            events.push({type: 'O', frame: s.frame, at: s.start})
            stack.push(s)
        }
        while (stack.length) close()
        profiles.push({type: 'evented', name: 'Qimo 线程 ' + tid, unit: 'nanoseconds',
            startValue: 0, endValue: events.at(-1).at, events})
    }
    return json({$schema: 'https://www.speedscope.app/file-format-schema.json',
        exporter: 'Qimo', shared: {frames}, profiles})
}

// profile.proto 只需非负 varint、UTF-8、嵌套消息和 packed 整数列。
// 用除法保留超过 32 位的值。此处使用的字段号 1 至 14 均为单字节标签。
function varint(n) {
    count(n)
    const bytes = []
    while (n >= 128) {
        bytes.push(n % 128 + 128)
        n = Math.floor(n / 128)
    }
    bytes.push(n)
    return bytes
}
function scalar(id, n) {
    return Buffer.from([8 * id, ...varint(n)])
}
function blob(id, bytes) {
    return Buffer.concat([Buffer.from([8 * id + 2, ...varint(bytes.length)]), bytes])
}
function message(id, ...fields) {
    return blob(id, Buffer.concat(fields))
}
function packed(id, numbers) {
    return blob(id, Buffer.from(numbers.flatMap(varint)))
}

function pprof(doc) {
    check(doc.format === 'QIMOPROF2' && typeof doc.detailed === 'boolean', '需要 QIMOPROF2 剖析 JSON')
    const heap = record(doc.liveHeap)
    const live = count(doc.gcCycles) > 0, threads = count(doc.threads, 1)
    count(heap.cycle, live ? 1 : 0, doc.gcCycles)
    count(heap.thread, live ? 1 : 0, live ? threads : 0)
    count(heap.heapBytes, 0, live ? count(doc.peakHeapBytes) : 0)
    check(count(heap.objectBytes) + count(heap.otherBytes) === heap.heapBytes, '快照堆字节总量不符')
    const types = [['self_wall', 'nanoseconds'], ['calls', 'count'], ['alloc_space', 'bytes']]
    if (live) types.push(['inuse_space', 'bytes'], ['inuse_objects', 'count'])
    const strings = new Map([['', 0]])
    function intern(s) {
        if (!strings.has(s)) strings.set(s, strings.size)
        return strings.get(s)
    }
    const fields = types.map(([type, unit]) =>
        message(1, scalar(1, intern(type)), scalar(2, intern(unit))))
    let id = 0, direct = 0, calls = 0, self = 0
    let objects = count(heap.unattributedObjects), bytes = count(heap.unattributedBytes)
    check((bytes === 0) === (objects === 0), '未归属对象数和字节数不匹配')
    for (const row of list(doc.rows, 1, 65536)) {
        record(row)
        const name = intern(label(row.name))
        const loc = position(row.location)
        count(row.totalNs, count(row.selfNs))
        self = count(self + row.selfNs)
        calls = count(calls + count(row.calls, 1))
        direct = count(direct + count(row.allocatedBytes))
        bytes = count(bytes + count(row.liveBytes, 0, count(row.peakLiveBytes)))
        objects = count(objects + count(row.liveObjects))
        check((row.liveBytes === 0) === (row.liveObjects === 0), '存活对象数和字节数不匹配')
        const values = [row.selfNs, row.calls, row.allocatedBytes]
        if (live) values.push(row.liveBytes, row.liveObjects)
        // 每行只有自身位置，绝不根据 totalNs 构造调用栈。
        id++
        fields.push(message(2, packed(1, [id]), packed(2, values)))
        fields.push(message(4, scalar(1, id), message(4, scalar(1, id),
            scalar(2, loc.line ?? 0), scalar(3, loc.col ?? 0))))
        fields.push(message(5, scalar(1, id), scalar(2, name),
            scalar(4, intern(loc.file ?? '')), scalar(5, loc.line ?? 0)))
    }
    check(direct === doc.directBytes && direct <= count(doc.allocatedBytes), '直接分配总数不符')
    check(bytes === heap.objectBytes && objects === count(heap.objects) &&
        (bytes === 0) === (objects === 0), '快照对象总量不符')
    const captured = count(doc.traceCaptured, 0, 8192), dropped = count(doc.traceDropped)
    if (captured || dropped) check(count(captured + dropped) === calls + doc.gcCycles, '追踪总数与计数不符')
    const comments = [
        'Qimo QIMOPROF2: flat function totals across threads. self_wall includes waits.',
        'Threads: ' + threads + ', calls: ' + calls + ', self_wall (ns): ' + self +
            ', detailed: ' + doc.detailed + '.',
        'Attributed allocations only. Excluded bytes: ' + (doc.allocatedBytes - direct) + '.',
    ]
    if (live) comments.push('Live objects after GC on thread ' + heap.thread + ', cycle ' +
        heap.cycle + '. Excluded unattributed bytes: ' + heap.unattributedBytes +
        ', objects: ' + heap.unattributedObjects + '.')
    else comments.push('No GC snapshot.')
    fields.push(scalar(10, count(doc.elapsedNs)), packed(13, comments.map(intern)),
        scalar(14, intern('self_wall')))
    for (const s of strings.keys()) fields.push(blob(6, Buffer.from(s)))
    return gzipSync(Buffer.concat(fields))
}

// 竞争样本的 path 是业务数据路径。SARIF 只引用源码位置，保留两端任务和意图。
function sourceLocation(end, tasks) {
    record(end)
    const task = count(end.task, 1, tasks)
    check(end.mode === 'read' || end.mode === 'write', '未知文件访问意图')
    const {file, line, col} = position(end.location)
    check(file, '竞争记录缺少源码位置')
    const parts = file.replaceAll('\\', '/').replace(/^\.\/+/u, '').split('/')
    check(parts.every(p => p && !/[:]|[. ]$/u.test(p)), 'SARIF 仅接收相对源码路径，禁止父目录')
    const uri = parts.map(encodeURIComponent).join('/')
    return {
        physicalLocation: {artifactLocation: {uri}, region: {startLine: line, startColumn: col}},
        message: {text: '任务 ' + task + (end.mode === 'write' ? ' 尝试写入' : ' 尝试读取')},
        properties: {task, mode: end.mode}
    }
}
function sarif(doc) {
    check(doc.schema === 'qimo/race/1' && doc.complete === true, '需要完整的 qimo/race/1 竞争报告')
    const obs = record(doc.observed)
    const conflicts = count(obs.conflicts), tasks = count(obs.tasks, 1, 1024)
    count(obs.files, conflicts ? 1 : 0, 1024)
    count(obs.accesses, conflicts ? 2 : 0, 1000000)
    check(obs.limit === 0 && doc.ok === (conflicts === 0) && doc.code === (conflicts ? 'E322' : ''),
        '竞争状态与记录不符')
    const size = Math.min(conflicts, 64)
    const results = list(obs.examples, size, size).map(pair => {
        record(pair)
        const first = sourceLocation(pair.first, tasks), second = sourceLocation(pair.second, tasks)
        check(pair.first.task !== pair.second.task &&
            (pair.first.mode === 'write' || pair.second.mode === 'write'), '无效的竞争记录')
        return {ruleId: 'E322', level: 'warning',
            message: {text: '[' + first.message.text + '](1)，' + second.message.text + '同一路径，未观察到同步。'},
            locations: [second], relatedLocations: [{id: 1, ...first}]}
    })
    const driver = {name: 'Qimo', rules: [{id: 'E322', name: 'UnsynchronizedFileAccess',
        shortDescription: {text: '两个任务访问同一路径且至少一方有写入意图，未观察到同步。'}}]}
    const omitted = conflicts - size
    const run = {tool: {driver}, columnKind: 'unicodeCodePoints', results, properties: {conflicts, omitted}}
    if (omitted) {
        const text = '原报告只列出前 64 对冲突，另有 ' + omitted + ' 对无样本。'
        run.invocations = [{executionSuccessful: true, toolExecutionNotifications: [{level: 'warning', message: {text}}]}]
    }
    return json({$schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0', runs: [run]})
}

function main(args) {
    if (args.length === 1 && args[0] === '--help') return console.log(help)
    const [mode, input, output] = args
    const convert = new Map([['speedscope', speedscope], ['pprof', pprof], ['sarif', sarif]]).get(mode)
    check(args.length === 3 && convert, help)
    const result = convert(read(input))
    fs.writeFileSync(output, result, {flag: 'wx'})
}
try {
    main(process.argv.slice(2))
} catch (error) {
    console.error('观测导出失败  ' + (error.code || error.message))
    process.exitCode = 1
}
