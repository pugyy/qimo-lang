// node 工具/格式验收.cjs [qimo.exe] [--seed N] [--cases 轮数] [--report 新报告.json] [--only 样例号]
// 每组先跑固定语料。生成器只产生有明确预期的互操作样例，不把语料拼接成程序或磁盘路径。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {crc32, gzipSync, gunzipSync, constants} = require('node:zlib')
const {zip, checkZip} = require('./格式语料/压卷参考.cjs')
const workbooks = require('./格式语料/工作簿参考.cjs')
const corpus = require('./格式语料/固定.json')

function options(args) {
    const tool = path.resolve(args[0] && !args[0].startsWith('--') ? args.shift() : 'qimo.exe')
    const out = {tool, seed:20261228, cases:96, only:0}
    const used = new Set()
    while (args.length) {
        const flag = args.shift(), arg = args.shift()
        assert(!used.has(flag) && arg, '选项重复或缺少参数 ' + flag)
        used.add(flag)
        if (flag === '--report') {
            out.report = path.resolve(arg)
            assert(!fs.existsSync(out.report), '报告路径已存在')
            continue
        }
        assert(['--seed','--cases','--only'].includes(flag), '未知选项 ' + flag)
        assert(/^(0|[1-9][0-9]*)$/.test(arg), '需要非负整数 ' + flag)
        const n = Number(arg)
        assert(n >= (flag === '--seed' ? 0 : 1) && n <= (flag === '--cases' ? 1024 : 0xffffffff),
            '参数越界 ' + flag)
        out[flag.slice(2)] = n
    }
    return out
}

const opt = options(process.argv.slice(2))
const report = {
    schema:1, seed:opt.seed, cases:opt.cases, only:opt.only,
    fixed:0, generated:0, checks:{}, total:0
}
const transcript = createHash('sha256')
let ordinal = 0, round = 0, queue = [], scratch, probe

function run(executable, args, input) {
    const r = spawnSync(executable, args, {
        cwd:scratch, input, encoding:'utf8', timeout:90000, maxBuffer:16 << 20, windowsHide:true
    })
    if (r.error) throw r.error
    if (r.signal || r.status !== 0) {
        const last = input ? r.stdout.trimEnd().split('\n').at(-1).slice(0, 160) : r.stdout.slice(0, 1200)
        throw new Error([r.signal || r.status, last, r.stderr.slice(0, 1200)].join('\n'))
    }
    return r.stdout
}

function flush() {
    if (!queue.length) return
    let lines
    try {
        const raw = run(probe, [], JSON.stringify(queue.map(item => item.input)))
        assert(raw.endsWith('\n'), '答复没有行尾')
        lines = raw.trimEnd().split(/\r?\n/)
        assert.equal(lines.length, queue.length, '每个请求应有一条答复')
    } catch (error) {
        throw new Error('执行第 ' + queue[0].input.号 + ' 至 ' + queue.at(-1).input.号 + ' 条时出错', {cause:error})
    }
    for (let i = 0; i < queue.length; i++) {
        const {input, test, invalid, group} = queue[i]
        try {
            const result = JSON.parse(lines[i])
            assert.equal(result.号, input.号)
            assert.equal(typeof result.答, 'string')
            assert.equal(typeof result.错, 'string')
            if (invalid) {
                assert.equal(result.答, '')
                assert.match(result.错, test)
                assert(!result.错.includes('未注册的样例类别'))
            } else {
                assert.equal(result.错, '')
                test(result.答)
            }
            transcript.update(JSON.stringify([input,result]) + '\n')
            const row = report.checks[input.类] ??= {accepted:0, rejected:0}
            row[invalid ? 'rejected' : 'accepted']++
            report[group ? 'generated' : 'fixed']++
            report.total++
        } catch (error) {
            const msg = '样例 ' + input.号 + ' ' + input.类 + '，' + (group ? '生成轮 ' + group : '固定语料') +
                '\n追加 --only ' + input.号 + ' 可单独复现\n' + JSON.stringify(input).slice(0, 500)
            throw new Error(msg, {cause:error})
        }
    }
    queue = []
}

function add(类, 文, test, fields = {}) {
    const 号 = ++ordinal
    if (opt.only && opt.only !== 号) return
    const input = {号,类,文,式:'',换:'',键:[],值:[],...fields}
    queue.push({input,test,invalid:test instanceof RegExp,group:round})
    if (queue.length === 64) flush()
}

const json = expected => ans => assert.deepEqual(JSON.parse(ans), expected)
const same = expected => ans => assert.equal(ans, expected)

// RFC 8259 的数字语法和契墨有类型的数值转换分开检查。
// https://www.rfc-editor.org/rfc/rfc8259.html
function document(raw, keys = []) {
    const value = JSON.parse(raw)
    add('JSON', raw, json(true))
    add('JSON路径', raw, json(keys.reduce((v, k) => {
        assert(Object.hasOwn(v, k))
        return v[k]
    }, value)), {键:keys})
}

function jsonFixtures() {
    const data = corpus.json
    for (const text of data.values) document(text)
    for (const text of data.syntaxOnly) {
        JSON.parse(text)
        add('JSON', text, json(true))
    }
    for (const text of data.invalid) {
        assert.throws(() => JSON.parse(text), SyntaxError)
        add('JSON', text, /^JSON 第 [1-9]\d* 字节/)
    }
    for (const text of data.strict) {
        JSON.parse(text)
        add('JSON', text, /重复键|转义无效/)
    }
    for (const [raw, keys] of data.paths) document(raw, keys)
    for (const [raw, keys] of data.badPaths) add('JSON路径', raw, /JSON|路径/, {键:keys})
    for (const row of data.badRecords) add('JSON单据', JSON.stringify(row), /^JSON \$/)
    document('['.repeat(64) + '0' + ']'.repeat(64))
    add('JSON', '['.repeat(65) + '0' + ']'.repeat(65), /64 层/)
}

// 路径提取要保留数字拼写，不能用 JSON.parse 后的双精度值当期望结果。
function numberFields(number, label) {
    const total = '{"金额":' + number + ',"门店":' + JSON.stringify(label) + '}'
    const source = '{"记录": [ ' + total + ' ], "标签":' + JSON.stringify(label) + '}'
    add('JSON路径', source, same(number), {键:['记录','0','金额']})
    add('JSON路径', source, same('[' + total + ']'), {键:['记录']})
    add('JSON文本', source, same(label), {式:'标签'})
}

function numberFixtures() {
    for (const n of [...corpus.json.syntaxOnly,'12345678901234567.89','0.123456789012345678','10.10','1.2300e+03']) {
        add('JSON路径', ' \t' + n + '\r\n', same(n))
        numberFields(n, '甲🌊')
    }
    const bill = '{"门店":"\\u7532","订单号":18446744073709551615,"金额":10.10}'
    add('JSON文本', bill, same('甲'), {式:'门店'})
    add('JSON路径', bill, same('10.10'), {键:['金额']})
    add('JSON路径', bill, same('18446744073709551615'), {键:['订单号']})
    add('JSON文本', bill, /文本字段/, {式:'订单号'})
    // 即使字段已经找到，也必须核对其余字段、层数及全部尾部内容。
    for (const rest of ['{"k":1,"\\u006b":2}','1e+','01','"\\ud800"','['.repeat(65)+'0'+']'.repeat(65)]) {
        const raw = '{"名":"甲","其他":' + rest + '}'
        add('JSON路径', raw, /JSON/, {键:['名']})
        add('JSON文本', raw, /JSON/, {式:'名'})
    }
    // 已有类型仍按自己的范围和规范写法处理，不把原文混进 JSON（值）。
    add('JSON定点', '10.10', same('10.1'))
    add('JSON定点', '-0', same('0'))
    add('JSON定点', '1.2300e+03', same('1230'))
    add('JSON定点', '0.123456789012345678', same('0.123456789012345678'))
    add('JSON定点', '1E+500', /定点/)
    add('JSON单据', '{"名":"甲","件":18446744073709551615,"完成":true,"标签":[]}', /^JSON 第 /)
}

function generateNumber() {
    const digits = count => list(count, () => String(integer(10))).join('')
    const number = pick(['','-']) + (1 + integer(9)) + digits(integer(40)) +
        '.' + digits(1 + integer(24)) + pick(['e+','e-','E+','E-']) + digits(4)
    numberFields(number, '订单' + round)
}

// RFC 4180 使用 CRLF。契墨输出固定 LF，并保护首字段中的 BOM。
// https://www.rfc-editor.org/rfc/rfc4180.html
function csv(rows) {
    const quote = s => '"' + s.replaceAll('"', '""') + '"'
    const quoted = rows.map(row => row.map(quote).join(',') + '\r\n').join('')
    const plain = rows.map((row, i) => row.map((s, j) =>
        /[",\r\n]/.test(s) || (!i && !j && s.startsWith('\ufeff')) ? quote(s) : s
    ).join(',') + '\n').join('')
    add('CSV读', quoted, json(rows))
    add('CSV写', JSON.stringify(rows), same(plain))
}

function csvFixtures() {
    for (const [text, rows] of corpus.csv.read) {
        add('CSV读', text, json(rows))
        csv(rows)
    }
    for (const text of corpus.csv.invalid) add('CSV读', text, /第 \d+ 行/)
    for (const rows of corpus.csv.badRows) add('CSV写', JSON.stringify(rows), /第 \d+ 行/)
}

// RFC 1952 单成员 GZip。额外字段、原文件名、注释和头部 CRC 一起参与独立校验。
// https://www.rfc-editor.org/rfc/rfc1952.html
const b64 = b => b.toString('base64')
const hex = b => b.toString('hex').toUpperCase()
function header(gz) {
    const first = Buffer.from(gz.subarray(0,10))
    first[3] = 2 | 4 | 8 | 16
    const extra = Buffer.from([6,0,0x51,0x4d,2,0,1,2])
    const head = Buffer.concat([first, extra, Buffer.from('note.txt\0test\0')])
    const sum = Buffer.alloc(2)
    sum.writeUInt16LE(crc32(head) & 0xffff)
    return Buffer.concat([head, sum, gz.subarray(10)])
}

function gzip(value, mode = {}) {
    const text = typeof value === 'string'
    const raw = text ? Buffer.from(value) : value
    const arg = text ? value : b64(raw)
    const encoded = gzipSync(raw, mode)
    add(text ? 'GZip解' : 'GZip解字节', b64(encoded), same(arg))
    add(text ? 'GZip压' : 'GZip压字节', arg, answer => {
        const bytes = Buffer.from(answer, 'base64')
        assert.equal(b64(bytes), answer)
        assert.deepEqual(bytes.subarray(0,3), Buffer.from([31,139,8]))
        assert.equal(bytes.readUInt32LE(bytes.length - 4), raw.length)
        assert.equal(bytes.readUInt32LE(bytes.length - 8), crc32(raw))
        assert.deepEqual(gunzipSync(bytes, {maxOutputLength:Math.max(1, raw.length)}), raw)
    })
}

function gzipFixtures() {
    for (const s of corpus.gzip.text) gzip(s)
    for (const s of corpus.gzip.bytes) gzip(Buffer.from(s, 'hex'))
    const all = Buffer.from(Array.from({length:256}, (_, i) => i))
    gzip(all)
    const long = '契墨批量记录 abc-0123456789\n'.repeat(1300)
    gzip(long, {level:0})
    gzip(long, {strategy:constants.Z_FIXED})
    gzip(long, {level:9})
    const gz = header(gzipSync('说明🌊'))
    assert.equal(gunzipSync(gz).toString(), '说明🌊')
    add('GZip解', b64(gz), same('说明🌊'))
    const wrongCheck = Buffer.from(gz)
    wrongCheck[wrongCheck.length - 8] ^= 1
    const wrongSize = Buffer.from(gz)
    wrongSize[wrongSize.length - 4] ^= 1
    for (const data of [gz.subarray(0, 12), gz.subarray(0, -1), wrongCheck, wrongSize]) {
        assert.throws(() => gunzipSync(data))
        add('GZip解字节', b64(data), /GZip/)
        add('GZip解', b64(data), /GZip/)
    }
    add('GZip解', b64(gzipSync(all)), /UTF-8/)
    add('GZip解', 'abc*', /Base64/)
    add('GZip解字节', 'abc*', /Base64/)
}

function archive(entries, modes) {
    const contents = entries.map(([, data]) => hex(data))
    add('ZIP写', '', value => checkZip(value, entries), {
        键:entries.map(([name]) => name), 值:contents.map((s, i) => i % 2 ? s : s.toLowerCase())
    })
    const expected = Object.fromEntries(entries.map(([k], i) => [k, contents[i]]))
    for (const mode of modes) add('ZIP读', hex(zip(entries, mode)), json(expected))
}

function zipFixtures() {
    for (const list of corpus.zip.files) {
        archive(list.map(([k, data]) => [k, Buffer.from(data, 'hex')]), ['store','deflate','mix','stream'])
    }
    for (const [键, 值] of corpus.zip.badWrite) add('ZIP写', '', /归档/, {键,值})
    const original = zip([['abc', Buffer.from('test')]], 'store')
    const wrongCRC = Buffer.from(original)
    wrongCRC[33] ^= 1
    for (const sample of ['', 'GG', hex(original.subarray(0, -1)), hex(wrongCRC)]) {
        add('ZIP读', sample, /ZIP/)
    }
}

// 只在共有语法上做差分。契墨特有的属性和替换写法另用明确的期望值。
// https://tc39.es/ecma262/multipage/text-processing.html#sec-regexp-regular-expression-objects
function pattern(文, 式, 换, flags = '', local) {
    let matches, replacement
    if (local) {
        [matches, replacement] = local
    } else {
        const expr = new RegExp(式, flags + 'gu')
        matches = Array.from(文.matchAll(expr), m => m[0])
        replacement = 文.replace(expr, 换)
        if (flags) 式 = '(?' + flags + ')' + 式
    }
    add('正则匹配', 文, json(matches.length > 0), {式})
    add('正则查找', 文, json(matches), {式})
    add('正则替换', 文, same(replacement), {式,换})
}

function regexFixtures() {
    for (const parts of corpus.regex.shared) pattern(...parts)
    for (const [text, expr, rep, ...local] of corpus.regex.local) pattern(text, expr, rep, '', local)
    for (const 式 of corpus.regex.invalid) {
        assert.throws(() => new RegExp(式, 'u'), SyntaxError)
        for (const op of ['正则匹配','正则查找','正则替换']) add(op, 'abc', /\S/, {式})
    }
}

// Mulberry32 只用于可复现的样本选择。字节与字符串均来自固定种子。
let state = opt.seed
function integer(limit) {
    state = (state + 0x6d2b79f5) >>> 0
    let x = Math.imul(state ^ (state >>> 15), state | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return Math.floor(((x ^ (x >>> 14)) >>> 0) * limit / 0x100000000)
}
const pick = group => group[integer(group.length)]
const list = (n, fn) => Array.from({length:n}, (_, i) => fn(i))
const bytes = n => Buffer.from(list(n, () => integer(256)))
const alphabet = ['契','墨','🌊','𠀀','e\u0301','', 'A','9','/','\\','"',',',' ', '\r','\n','\t','\0','\ufeff']
const word = () => list(integer(13), () => pick(alphabet)).join('')
function tree(depth) {
    const kind = integer(depth === 0 ? 4 : 6)
    if (kind === 0) return null
    if (kind === 1) return integer(2) === 0
    if (kind === 2) return (integer(2000001) - 1000000) / 8
    if (kind === 3) return word()
    if (kind === 4) return list(integer(5), () => tree(depth - 1))
    return Object.fromEntries(list(integer(5), i => [String(i) + word(), tree(depth - 1)]))
}

function generate() {
    const doc = {标签:list(integer(5), word), 完成:integer(2) === 0, 件:integer(10000), 名:word()}
    const key = word()
    const nested = JSON.stringify({[key]:[tree(3), doc]}, null, integer(3))
    document(nested)
    document(nested, [key, '1', '名'])
    add('JSON单据', JSON.stringify(doc), json(doc))
    add('JSON', nested.slice(0, -1), /^JSON 第 [1-9]\d* 字节/)
    const columns = 1 + integer(5)
    csv(list(1 + integer(6), () => list(columns, word)))
    add('CSV读', '"' + word().replaceAll('"', '""'), /未闭合的引号/)
    const mode = pick([{level:0}, {level:9}, {strategy:constants.Z_FIXED}])
    gzip(word().repeat(1 + integer(20)), mode)
    const chunk = bytes(pick([0,1,2,3,15,16,17,255,256,257,integer(2049)]))
    gzip(chunk, mode)
    const files = list(1 + integer(4), i => [
        pick(['目录/','资料/🌊/','']) + i + pick(['.bin','-档.txt','.dat']),
        i === 0 ? chunk : bytes(integer(129))
    ])
    archive(files, [pick(['mix','deflate','store','stream'])])
    const sample = list(5 + integer(25), () => pick(['a','b','c','契','墨','🌊','0','1',' ','A'])).join('')
    const atom = pick(['a','🌊','[ab]','[0-9]','(?:契|墨)','[^ c]','[A-Za-z]'])
    const quantifier = pick(['','?','+','{1,3}','+?','{2}'])
    const suffix = pick(['','[01]?','(?:a|b)','[契墨]?', '$'])
    pattern(sample, '(' + atom + quantifier + ')' + suffix, pick(['$1','[$&]','$$','替换','']))
}

function build(name) {
    const source = path.join(__dirname, '格式语料', name+'.qm')
    const copy = path.join(scratch, name+'.qm')
    probe = path.join(scratch, name+'.exe')
    fs.copyFileSync(source, copy, fs.constants.COPYFILE_EXCL)
    run(opt.tool, ['构建', copy, probe])
}

function main() {
    assert.equal(corpus.schema, 1)
    assert.equal(typeof crc32, 'function', '请使用 Node.js 24')
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-formats-'))
    try {
        build('读写')
        const terminal = probe
        jsonFixtures()
        csvFixtures()
        gzipFixtures()
        zipFixtures()
        regexFixtures()
        flush()
        for (round = 1; round <= opt.cases; round++) generate()
        flush()
        // 第二组才授予临时程序文件权限，并保持原终端语料的样例号和随机序列不变。
        if (!opt.only || opt.only > ordinal) {
            build('工作簿')
            round = 0
            workbooks.fixtures(add)
            flush()
            for (round = 1; round <= opt.cases; round++) workbooks.generate(add, integer, pick)
            flush()
        }
        // 追加原文精度语料，保持已有终端和工作簿语料的编号及随机序列不变。
        if (!opt.only || opt.only > ordinal) {
            probe = terminal
            round = 0
            numberFixtures()
            for (round = 1; round <= opt.cases; round++) generateNumber()
            flush()
        }
        assert(report.total, '样例号超过本轮总数 ' + ordinal)
        if (!opt.only) {
            assert.equal(report.total, ordinal)
            assert.equal(Object.keys(report.checks).length, 19)
            assert(report.fixed && report.generated)
        }
        report.transcriptSHA256 = transcript.digest('hex')
        if (opt.report) fs.writeFileSync(opt.report, JSON.stringify(report, null, 2) + '\n', {flag:'wx'})
        console.log('格式验收通过，共 ' + report.total + ' 项，固定语料 ' + report.fixed +
            ' 项，生成 ' + report.generated + ' 项，种子 ' + opt.seed + '，轮数 ' + opt.cases)
    } catch (error) {
        console.error('复现参数 --seed ' + opt.seed + ' --cases ' + opt.cases + (opt.only ? ' --only ' + opt.only : ''))
        throw error
    } finally {
        fs.rmSync(scratch, {recursive:true, force:true, maxRetries:3})
    }
}
main()
