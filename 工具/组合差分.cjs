// 分层组合差分。保留语义差分.cjs 的历史共同语法集，这里另外用独立模型验算。
// 每个编号单独决定源码和输入。QVM 只接收它能解析的原样子集，不改写新语法。
// 预期失败的样本单独编译、执行，不能让首个溢出遮住后续结果。
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {parseArgs} = require('node:util')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {WASI} = require('node:wasi')
const string = {type:'string'}
const {values:opt} = parseArgs({options:{
    tool:string, portable:{type:'boolean'}, report:string, qvm:string,
    seed:string, start:string, count:string, batch:string,
}})
function integer(key, fallback, min, max) {
    const n = Number(opt[key] ?? fallback)
    if (!Number.isSafeInteger(n) || n<min || n>max) throw Error('选项越界 --'+key)
    return n
}
const seed = integer('seed',20261227,1,0xffffffff)
const start = integer('start',0,0,1000000000)
const count = integer('count',1024,1,1000000)
const batch = integer('batch',128,1,512)
const tool = path.resolve(opt.tool || 'qimo.exe')
const vm = opt.qvm ?? (opt.portable ? '' : process.env.QIMO_QVM || '')
const here = process.platform+'-'+process.arch
const local = {'win32-x64':'windows-x64','linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-arm64':'macos-arm64'}[here]
if (!opt.portable && local!=='windows-x64' || !local) {
    throw Error('原生开发工具需要 Windows x64，随行工具请指定 --portable')
}
const native = opt.portable ? local && local!=='windows-x64' : true
const wasi = !opt.portable || !native
const targets = [...(vm?['QVM-1.1']:[]),...(native?[local]:[]),...(wasi?['WASI']:[]),'BigInt']
const groups = Object.fromEntries([
    'i64Edges','division','shortCircuit','dictSnapshots','binaryFractions',
    'closures','pathWrites','unions','binary64Bits','fixedRound','fixedProduct',
    'fixedDivide','fixedWide','mixedState','mixedBranches','mixedAmounts',
].map(k=>[k,0]))
const kinds = Object.keys(groups)
const shared = new Set(['i64Edges','division','shortCircuit','dictSnapshots','binaryFractions'])
const declarations = `结构 数栏（量：整数）
结构 数组栏（各栏：列表[数栏]）
结构 款项（款：定点）
联合 阶段[T] {
    待审
    批准（数：T，依据：文本）
    退回（错：文本）
}
`
const min = -(1n<<63n), max = (1n<<63n)-1n
const edges = [min,min+1n,-(1n<<53n)-1n,-(1n<<53n),-2147483648n,-1n,0n,1n,2147483647n,
    2147483648n,(1n<<53n)-1n,1n<<53n,(1n<<53n)+1n,max-1n,max]
function random(id) {
    let state = (seed ^ Math.imul(id+1,0x9e3779b1))>>>0
    return n=>{
        state = (state+0x6d2b79f5)>>>0
        let v = Math.imul(state^(state>>>15),1|state)
        v ^= v+Math.imul(v^(v>>>7),61|v)
        return ((v^(v>>>14))>>>0)%n
    }
}
// 定点模型只有整数和分数运算。分子、分母均可为负，恰好一半时单独处理。
function decimal(n,places) {
    const digits = String(n<0n?-n:n).padStart(places+1,'0')
    return (n<0n?'-':'')+(places?digits.slice(0,-places)+'.'+digits.slice(-places):digits)
}
function rounded(n,d,mode) {
    if (d===0n) throw Error('参考模型除零')
    const sign = (n<0n)!==(d<0n) ? -1n : 1n
    if (n<0n) n = -n
    if (d<0n) d = -d
    const q = n/d, twice = n%d*2n
    const up = twice>d || twice===d && (mode==='四舍五入' || q%2n!==0n)
    return sign*(up?q+1n:q)
}
const scale = n=>10n**BigInt(n)
const fixed = (n,places)=>'定点（'+decimal(n,places)+'）'
function bits(n) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0,n)
    return view.getBigInt64(0)
}

function make(id) {
    const pick = random(id)
    const choose = xs=>xs[pick(xs.length)]
    const kind = kinds[id%kinds.length], turn = Math.floor(id/kinds.length)
    const edge = edges[turn%edges.length]
    let x = BigInt(pick(20001)-10000), y = BigInt(pick(19999)-9999)
    let code, expected, type = '整数'
    switch (kind) {
    case 'i64Edges': {
        x = edge
        const step = BigInt(pick(1025))
        y = x<0n ? step : -step
        if (pick(2)) {
            code = '返回 甲 + 乙'
            expected = x+y
        } else {
            y = -y
            code = '返回 甲 - 乙'
            expected = x-y
        }
        break
    }
    case 'division':
        x = edge
        y = choose([-65537n,-7n,-3n,-2n,2n,3n,7n,65537n,max])
        type = '文本'
        code = '返回 文本（整除（甲，乙）） + “,” + 文本（甲 % 乙）'
        expected = x/y+','+x%y
        break
    case 'shortCircuit':
        if (turn%3===0) {
            if (pick(2)) x = max
            code = '若 甲 == 9223372036854775807 或 甲 + 1 > 乙 { 返回 甲 }\n    返回 乙'
            expected = x===max || x+1n>y ? x : y
        } else if (turn%3===1) {
            if (pick(2)) x = min
            code = '若 甲 != -9223372036854775808 且 甲 - 1 < 乙 { 返回 乙 }\n    返回 甲'
            expected = x!==min && x-1n<y ? y : x
        } else {
            if (pick(2)) y = 0n
            code = '若 乙 == 0 或 整除（甲，乙） > 1 { 返回 甲 }\n    返回 乙'
            expected = y===0n || x/y>1n ? x : y
        }
        break
    case 'dictSnapshots': {
        const key = choose(['','甲','1','  ','🙂','甲🙂'])
        const alt = choose([key,'乙','甲','🙂'])
        code = `令 可变 表：字典[整数] = 字典（）
    记入（表，“${key}”，甲）
    令 原 = 表
    记入（表，“${alt}”，取值（表，“${alt}”，0） + 乙）
    返回 取值（原，“${key}”，0） - 取值（表，“${alt}”，0） + 长度（表）`
        expected = x-(key===alt?x+y:y)+(key===alt?1n:2n)
        break
    }
    case 'binaryFractions': {
        // 二进制有限展开，精确参考用公分母而非宿主浮点运算。
        const d = 1n<<BigInt(1+pick(8)), limit = x*2n+y
        code = `令 值 = 甲 / ${d} + 乙 / ${2n*d}
    若 值 × ${2n*d}.0 == ${limit}.0 且 值 < 乙 / ${d} { 返回 甲 }
    若 值 × ${2n*d}.0 == ${limit}.0 { 返回 乙 }
    返回 30000`
        expected = limit < 2n*y ? x : y
        break
    }
    case 'closures': {
        const k = BigInt(1+pick(31))
        code = `令 增 = 甲 + 乙
    令 算 = 函（值：整数） → 值 × ${k} + 增
    令 复 = 函（值：整数） → 算（值 - 乙） + 甲
    返回 复（算（甲））`
        expected = (x*k+x)*k+x+y+x
        break
    }
    case 'pathWrites': {
        const i = pick(2), j = pick(2)
        const old = [x,y], now = old.slice()
        now[i] += y
        now[j] -= x
        code = `令 可变 现 = 数组栏（[数栏（甲），数栏（乙）]）
    令 原 = 现
    现.各栏[${i}].量 = 现.各栏[${i}].量 + 乙
    现.各栏[${j}].量 = 现.各栏[${j}].量 - 甲
    返回 现.各栏[0].量 × 7 + 现.各栏[1].量 - 原.各栏[${i}].量`
        expected = now[0]*7n+now[1]-old[i]
        break
    }
    case 'unions': {
        const k = turn%3
        const variant = ['阶段[整数].待审','阶段.批准（依据：“甲🙂”，数：甲）','阶段[整数].退回（“已退回”）'][k]
        code = `令 件：阶段[整数] = ${variant}
    返回 分辨 件 {
        待审 → 甲 - 乙
        批准（值，号） → 值 + 乙 + 长度（号）
        退回（原因） → 乙 - 长度（原因）
    }`
        expected = [x-y,x+y+2n,y-3n][k]
        break
    }
    case 'binary64Bits': {
        const d = choose([3,7,10,11,99,1000])
        const a = choose(['0.1','0.2','1.125','0.0078125','0.00001'])
        code = `返回 小数位型（（甲 / ${d} + ${a}） × （乙 / 17））`
        expected = bits((Number(x)/d+Number(a))*(Number(y)/17))
        break
    }
    case 'fixedRound':
    case 'fixedProduct':
    case 'fixedDivide': {
        const p = pick(7), mode = pick(2)?'五成双':'四舍五入'
        // 强制覆盖正负半数、低于半数、高于半数和末位奇偶。
        const a = (turn%2?-1n:1n)*(BigInt(pick(1000000))*10n+choose([0n,1n,4n,5n,5n,6n,9n]))
        const b = (pick(2)?-1n:1n)*BigInt(1+pick(9999))
        const right = 1+pick(5), unit = scale(right)
        let expr, result
        if (kind==='fixedRound') {
            expr = '舍入（'+fixed(a,p+1)
            result = rounded(a,10n,mode)
        } else if (kind==='fixedProduct') {
            expr = '约乘（'+fixed(a,p+1)+'，'+fixed(b,right)
            result = rounded(a*b,10n*unit,mode)
        } else {
            expr = '约除（'+fixed(a,p+1)+'，'+fixed(b,right)
            result = rounded(a*unit,10n*b,mode)
        }
        type = '文本'
        code = `返回 定点文本（${expr}，${p}，“${mode}”），${p}）`
        expected = decimal(result,p)
        break
    }
    case 'fixedWide': {
        const sign = turn%2?1n:-1n
        const a = sign*(scale(38)-1n-BigInt(pick(10000)))
        const b = sign*BigInt(1+pick(9999))
        type = '文本'
        code = `返回 定点文本（${fixed(a,18)} - ${fixed(b,18)}，18）`
        expected = decimal(a-b,18)
        break
    }
    case 'mixedState': {
        // 随机的小状态机。不同顺序组合快照、闭包调用、跨下标和同下标更新。
        const cells = [x,y], shift = BigInt(pick(201)-100)
        const lines = [
            '令 可变 现 = 数组栏（[数栏（甲），数栏（乙）]）',
            '令 原 = 现',
            '令 调 = 函（值：整数） → 值 + （'+shift+'）',
        ]
        const steps = 3+pick(5)
        for (let i=0;i<steps;i++) {
            const to = pick(2), from = pick(2), snapshot = pick(3)===0
            const op = pick(2)?'+':'-'
            const b = (snapshot?[x,y]:cells)[from]+shift
            cells[to] = op==='+' ? cells[to]+b : cells[to]-b
            lines.push(`现.各栏[${to}].量 = 现.各栏[${to}].量 ${op} 调（${snapshot?'原':'现'}.各栏[${from}].量）`)
        }
        lines.push('返回 现.各栏[0].量 × 17 - 现.各栏[1].量 + 原.各栏[0].量')
        code = lines.join('\n    ')
        expected = cells[0]*17n-cells[1]+x
        break
    }
    case 'mixedBranches': {
        const same = !!pick(2), hit = !!pick(2)
        const key = same?'键':'“甲”'
        code = `令 键 = “甲” + 字符（0） + “🙂”
    令 可变 表：字典[阶段[整数]] = 字典（）
    记入（表，键，阶段.批准（甲，“前”））
    令 旧 = 表
    记入（表，${key}，阶段[整数].退回（“新🙂”））
    令 件 = 取值（${hit?'表':'旧'}，键，阶段[整数].待审）
    令 算 = 函（数：整数） → 数 × 3 + 乙
    返回 分辨 件 {
        待审 → 0
        批准（数，号） → 算（数） + 长度（号）
        退回（错） → 算（长度（错））
    }`
        expected = hit && same ? 6n+y : x*3n+y+1n
        break
    }
    case 'mixedAmounts': {
        const a = x*10n+5n, b = y*10n-5n, i = pick(2)
        const mode = pick(2)?'五成双':'四舍五入'
        type = '文本'
        code = `令 可变 账 = [款项（${fixed(a,3)}），款项（${fixed(b,3)}）]
    令 旧 = 账
    账[${i}].款 = 舍入（账[${i}].款，2，“${mode}”）
    返回 定点文本（账[${i}].款 - 旧[${i}].款 + 账[${1-i}].款，3）`
        const value = i===0?a:b
        expected = decimal(rounded(value,10n,mode)*10n-value+(i===0?b:a),3)
        break
    }
    default: throw Error('未实现的测试分层 '+kind)
    }
    if (typeof expected==='bigint' && (expected<min || expected>max)) throw Error('参考整数越界 '+id)
    const name = '组合'+id
    const body = `函数 ${name}（甲：整数，乙：整数） → ${type} {\n    ${code}\n}\n`
    const call = `输出（${name}（${x}，${y}））\n`
    return {id,kind,body,call,expected:String(expected)}
}

// 这里的失败都发生在运行期。编译失败、超时、信号退出、错误码不符均拒绝。
const traps = [
    ['add','甲 + 乙',max,1n],
    ['subtract','甲 - 乙',min,1n],
    ['multiply','甲 × 乙',min,-1n],
    ['wideProduct','甲 × 乙',1n<<32n,-(1n<<32n)],
    ['divide','整除（甲，乙）',min,-1n],
    ['divideZero','整除（甲，乙）',2n,0n],
    ['modZero','甲 % 乙',3n,0n],
    ['floatZero','甲 / 乙',4n,0n,'小数'],
    ['lossy','甲 / 乙',(1n<<53n)+1n,1n,'小数'],
    ['abs','绝对值（甲）',min,0n],
    ['dictionary','取值（表，“键”，0）',max,1n,'整数',
        '令 可变 表：字典[整数] = 字典（）\n    记入（表，“键”，甲）\n    记入（表，“键”，取值（表，“键”，0） + 乙）\n    '],
    ['closure','算（乙）',min,1n,'整数','令 算 = 函（值：整数） → 甲 - 值\n    ',false],
    ['fixed','定点文本（定点（99999999999999999999999999999999999999） + 定点（1），0）',
        0n,0n,'文本','',false,'E111'],
].map(([name,expr,x,y,type='整数',prefix='',common=true,code='E110'])=>({
    name,common,code,
    src:`函数 验算（甲：整数，乙：整数） → ${type} {\n    ${prefix}返回 ${expr}\n}\n输出（验算（${x}，${y}））\n`,
}))

// 固定边界在每次重放时都运行，独立于随机样本数量和种子。
const rollback = `单位 米
单位 秒
函数 审量（量：整数） → 回执[整数] {
    若 量 < 0 { 返回 失败（“负数”） }
    返回 成功（量）
}
操作 改余（可变 账：列表[数栏]，可变 表：字典[整数]，量：整数） → 回执[整数]
    失败还原
    保证 失败时 账 == 原值（账） 且 表 == 原值（表）
{
    账[0].量 = 账[0].量 + 量
    记入（表，“余”，账[0].量）
    若 量 == 0 { 返回 失败（“空”） }
    接 余 = 审量（量）
    返回 成功（余）
}
`
function boundarySuite() {
    const rows = []
    function add(kind,common,x,y,code,answer,type='整数',op='函数') {
        const id = rows.length, name = '边界'+id
        const body = `${op} ${name}（甲：整数，乙：整数） → ${type} {\n    ${code}\n}\n`
        const call = `输出（${name}（${x}，${y}））\n`
        rows.push({id,kind,body,call,expected:String(answer),common})
    }
    // 同时保留旧列表和新列表，从两个方向穿过有符号短整数的表示边界。
    for (const power of [61n,62n]) for (const sign of [-1n,1n]) {
        for (const offset of [-1n,0n,1n]) for (const y of [-1n,1n]) {
            const x = sign*(1n<<power)+offset
            add('boxedInteger',true,x,y,`令 可变 表 = [甲，乙]
    令 原 = 表
    置（表，0，甲 + 乙）
    返回 文本（原[0]） + “|” + 文本（表[0]）`,x+'|'+(x+y),'文本')
        }
    }
    for (const x of [min,-(1n<<61n),-1n,0n,1n,1n<<61n,1n<<62n,max]) {
        for (const s of [0n,1n,2n,7n,15n,31n,32n,33n,59n,60n,61n,62n,63n]) {
            const expected = BigInt.asIntN(64, ((x<<s)|(x>>s))^(~x&255n))
            add('shiftAndMask',true,x,s,'返回 （（甲 << 乙） | （甲 >> 乙）） ^ （~甲 & 255）',expected)
        }
    }
    const init = `令 可变 表：字典[整数] = 字典（）
    遍历 i 在 范围（0，乙） { 记入（表，文本（i），甲+i） }
    令 原 = 表
    `
    for (const n of [0,1,2,3,4,7,8,9,15,16,17,31,32,33,64,127,256]) {
        const original = new Map(Array.from({length:n},(_,i)=>[String(i),17+i]))
        const before = original.get('0') ?? -1
        add('dictGrow',true,17,n,init+`记入（表，“0”，甲+乙）
    返回 长度（表） × 17 + 取值（原，“0”，-1） - 取值（表，“0”，-1）`,
            Math.max(n,1)*17+before-(17+n))
        const table = new Map(original)
        let sum = 0
        for (let i=0;i<n;i+=2) {
            sum += table.get(String(i))
            table.delete(String(i))
        }
        add('dictDelete',false,17,n,init+`令 可变 和 = 0
    遍历 i 在 范围（0，乙） {
        若 i % 2 == 0 {
            和 = 和 + 取或（移除（表，文本（i）），-1）
            断言 非 已填（移除（表，文本（i）））
        }
    }
    返回 和 + 长度（表） × 17 + 取值（原，“0”，-1）`,sum+table.size*17+before)
    }
    for (const x of [0,17,-13,37]) for (const y of [-3,0,7]) {
        const total = y>0 ? (x+y)*14+y : x*13-1-(y<0?2:1)
        add('rollback',false,x,y,`令 可变 现 = [数栏（甲）]
    令 可变 表：字典[整数] = 字典（）
    令 可变 号 = 0
    分辨 改余（可变 现，可变 表，乙） {
        成功（值） → { 号 = 值 }
        失败（错） → { 号 = 0 - 长度（错） }
    }
    返回 现[0].量 × 13 + 取值（表，“余”，-1） + 号`,total,'整数','操作')
    }
    // 各个变量都跨过循环后沿存活，覆盖可分配和必须回退的宽度。
    for (let n=1;n<=16;n++) {
        const names = Array.from({length:n},(_,i)=>'t'+i)
        const x = -7n, steps = 5n
        const values = names.map((_,i)=>x+BigInt(i+1))
        for (let round=0n;round<steps;round++) {
            values[0] += round
            for (let i=1;i<n;i++) values[i] += values[i-1]
        }
        const lines = names.map((name,i)=>'令 可变 '+name+' = 甲 + '+(i+1))
        lines.push('令 可变 轮 = 0','当 轮 < 乙 {')
        for (const [i,name] of names.entries()) lines.push('    '+name+' = '+name+' + '+(i?names[i-1]:'轮'))
        lines.push('    轮 = 轮 + 1','}','返回 '+names.join(' + '))
        add('loopLocals',true,x,steps,lines.join('\n    '),values.reduce((a,b)=>a+b,0n))
    }
    // 复合量纲保持整数语义。若先提升为双精度，2^53 + 1 会舍入，或在比较时中止。
    for (const x of [...edges,42n]) {
        const y=x===max?-1n:1n
        add('integerUnits',false,x,y,`令 量 = 甲 * 1米 * 1秒
    令 增 = 乙 * 1秒 * 1米
    令 和 = 量 + 增
    断言 和 - 增 == 量
    断言 和 != 量
    断言 和 <= 量 或 和 >= 量
    断言 3米 * 1秒 == 1.5米 * 2秒
    若 和 > 量 { 返回 1 }
    若 和 < 量 { 返回 -1 }
    返回 0`,x+y>x?1:-1)
    }
    // 解码失败是可恢复回执，与显式提升失败时的算术中止分开检查。
    // 同时覆盖正端舍入为 2^63、可表示的最大整数浮点数、合法的 -2^63。
    for (const x of [...edges,max-1023n,max-511n,min+1024n]) {
        add('exactPromotion',false,x,0n,`令 原 = 文本（甲）
    令 可变 普通 = 0
    分辨 解码（原，小数） {
        成功（数） → { 断言 数 == 甲 / 1；普通 = 1 }
        失败（错） → { 断言 长度（错） > 0 }
    }
    分辨 解码（原，小数[米*秒]） {
        成功（量） → { 断言 普通 == 1 且 量 == 甲 * 1米 * 1秒 }
        失败（错） → { 断言 普通 == 0 且 长度（错） > 0 }
    }
    返回 普通`,BigInt(Number(x))===x?1:0)
    }
    const bad = [['<<',64],['>>',-1]].map(([op,n])=>({
        name:'shift'+n,code:'E110',common:true,
        src:`函数 试移（甲：整数，乙：整数） → 整数 { 返回 甲 ${op} 乙 }\n输出（试移（15，${n}））\n`,
    }))
    for (const [name,expr] of [
        ['unitAdd','9223372036854775807米 * 1秒 + 1秒 * 1米'],
        ['unitSub','-9223372036854775808米 * 1秒 - 1秒 * 1米'],
        ['unitMul','4611686018427387904米 * 2秒'],
        ['unitDouble','9007199254740993米 * 1秒 == 1.0秒 * 1米'],
        ['int64MaxDiv','9223372036854775807 / 1'],
        ['int64MaxCast','小数（9223372036854775807米 * 1秒）'],
        ['int64MaxCompare','9223372036854775807米 * 1秒 == 1.0米 * 1秒'],
    ]) bad.push({name,code:'E110',common:false,src:`单位 米\n单位 秒\n输出（${expr}）\n`})
    const common = rows.filter(row=>row.common)
    execute(declarations+rollback+program(rows),program(common),
        (name,r,legacy)=>compare(name,r,legacy?common:rows,true))
    for (const trap of bad) execute(trap.src,trap.common?trap.src:'',(name,r)=>expectTrap(name,r,trap))
    return {
        boundaryCount:rows.length+bad.length,sharedBoundaryCount:common.length+bad.filter(t=>t.common).length,
        boundaryTrapCount:bad.length,
        boundarySHA256:sha().update(JSON.stringify([declarations,rollback,rows,bad])).digest('hex'),
    }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-composition-'))
const file = name=>path.join(temp,name)
const output = buf=>buf.toString('utf8').replaceAll('\r\n','\n')
function run(binary,args) {
    const r = spawnSync(binary,args,{timeout:120000,windowsHide:true,cwd:temp,maxBuffer:16<<20})
    if (r.error) throw r.error
    if (r.signal || r.status===null) throw Error(path.basename(binary)+' 异常退出 '+r.signal)
    return {status:r.status,out:output(r.stdout),err:output(r.stderr)}
}
function compile(args) {
    const r = run(tool,args)
    if (r.status!==0 || r.err) throw Error(args.join(' ')+' 编译失败 '+(r.err+r.out).slice(0,1600))
}
function runWasi(wasm) {
    const dest = file('输出.txt'), err = file('错误.txt')
    const stdout = fs.openSync(dest,'w'), stderr = fs.openSync(err,'w')
    let status
    try {
        const env = new WASI({version:'preview1',returnOnExit:true,stdout,stderr,args:['qimo']})
        const module = new WebAssembly.Module(fs.readFileSync(wasm))
        status = env.start(new WebAssembly.Instance(module,{wasi_snapshot_preview1:env.wasiImport}))
    } finally {
        fs.closeSync(stdout)
        fs.closeSync(stderr)
    }
    return {status,out:output(fs.readFileSync(dest)),err:output(fs.readFileSync(err))}
}
let serial = 0
function execute(src,commonSource,check) {
    const qm = file('样本.qm')
    if (vm && commonSource) {
        fs.writeFileSync(qm,commonSource)
        check('QVM-1.1',run(path.resolve(vm),['运行',qm]),true)
    }
    fs.writeFileSync(qm,src)
    if (native) {
        const exe = file('样本'+(++serial)+(here==='win32-x64'?'.exe':''))
        compile(opt.portable?['原编',qm,exe,'--目标',local]:['构建',qm,exe])
        check(local,run(exe,[]),false)
        fs.unlinkSync(exe)
    }
    if (wasi) {
        const wasm = file('样本.wasm')
        compile(['网编',qm,wasm])
        check('WASI',runWasi(wasm),false)
        fs.unlinkSync(wasm)
    }
}
function program(samples) {
    return samples.map(s=>s.body).join('')+samples.map(s=>s.call).join('')
}
function compare(name,r,samples,boundary=false) {
    if (r.status!==0 || r.err) throw Error(name+' 运行失败 '+r.status+' '+(r.err+r.out).slice(0,1600))
    const expected = samples.map(s=>s.expected).join('\n')+'\n'
    if (r.out===expected) return
    const actual = r.out.split('\n')
    const i = samples.findIndex((s,i)=>s.expected!==actual[i])
    if (i<0) throw Error(name+' 输出行数或结尾不符')
    const s = samples[i]
    if (boundary) throw Error(name+' 固定边界 '+s.kind+' '+s.id+' 期望 '+s.expected+'，实际 '+actual[i])
    throw Error(`${name} ${s.kind} 样本 ${s.id} 期望 ${s.expected}，实际 ${actual[i]}，重放 --seed ${seed} --start ${s.id} --count 1`)
}
function expectTrap(name,r,t) {
    const text = r.err+r.out
    const codes = Array.from(text.matchAll(/\[(E[0-9]{3})\]/g),m=>m[1])
    if (!(r.status>0) || codes.length!==1 || codes[0]!==t.code) {
        throw Error(`${name} ${t.name} 应以 ${t.code} 中止，实际退出 ${r.status} ${text.slice(0,1200)}`)
    }
}
const sha = ()=>createHash('sha256')
const hashFile = file=>sha().update(fs.readFileSync(file)).digest('hex')
const source = sha().update(declarations), results = sha(), subset = sha(), failures = sha()
let offset = start, sharedCount = 0
try {
    const boundaries = boundarySuite()
    for (const trap of traps) {
        execute(trap.src,trap.common?trap.src:'',(name,r)=>expectTrap(name,r,trap))
        failures.update(JSON.stringify(trap)+'\n')
    }
    for (;offset<start+count;offset+=batch) {
        const rows = Array.from({length:Math.min(batch,start+count-offset)},(_,i)=>make(offset+i))
        const common = rows.filter(s=>shared.has(s.kind))
        execute(declarations+program(rows),program(common),(name,r,legacy)=>compare(name,r,legacy?common:rows))
        for (const s of rows) {
            groups[s.kind]++
            // 每条源码及期望均有明确边界。摘要不依赖如何分批编译。
            source.update(JSON.stringify([s.id,s.kind,s.body,s.call])+'\n')
            results.update(s.expected+'\n')
        }
        for (const s of common) subset.update(JSON.stringify(s)+'\n')
        sharedCount += common.length
        if ((offset-start+batch)%(batch*50)===0) console.log('已核对',Math.min(count,offset-start+batch))
    }
    const report = {
        schema:'qimo/composition/1',seed,start,count,batch,tool:hashFile(tool),qvm:vm?hashFile(path.resolve(vm)):null,targets,
        groups,sharedCount,...boundaries,trapCount:traps.length,sharedTrapCount:traps.filter(t=>t.common).length,
        sourceSHA256:source.digest('hex'),resultSHA256:results.digest('hex'),
        sharedSHA256:subset.digest('hex'),trapSHA256:failures.digest('hex'),
    }
    if (opt.report) fs.writeFileSync(opt.report,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    console.log(JSON.stringify(report))
} catch (err) {
    console.error('重放当前批次 '+(opt.portable?'--portable ':'')+'--seed '+seed+' --start '+offset+
        ' --batch '+batch+' --count '+Math.min(start+count-offset,batch))
    throw err
} finally {
    fs.rmSync(temp,{force:true,recursive:true})
}
