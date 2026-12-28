// 受信临时编译器仅供对照测试。发行运行库没有导出密钥、传入盐或关闭随机性的入口。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const {WASI} = require('node:wasi')
const kernel = path.resolve(__dirname,'../内核')
const compiler = path.resolve(process.argv[2] || 'qmcc.exe')
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-hash-'))
const file = name => path.join(temp,name)
const src = name => file('内核/'+name)
const lo = name => src('本机/'+name)
function run(exe,args) {
    const r = spawnSync(exe,args,{windowsHide:true,timeout:180000,encoding:'utf8',cwd:temp})
    if (r.error) throw r.error
    assert.equal(r.status,0,[exe,...args,r.stderr,r.stdout.slice(-170)].join(' ').slice(0,900))
    return r.stdout.trim().split(/\r?\n/)
}
// 以独立的 64 位大整数实现核对 SipHash-1-3 的消息分块、轮数和小端尾部处理。
function reference(input,key) {
    const bytes = Buffer.from(input), a = key.readBigUInt64LE(), b = key.readBigUInt64LE(8)
    let s = [a^0x736f6d6570736575n,b^0x646f72616e646f6dn,a^0x6c7967656e657261n,b^0x7465646279746573n]
    const low = n => BigInt.asUintN(64,n)
    function rotate(x,r) {return low(x<<r | x>>(64n-r))}
    function mix(x,y,r) {
        s[x] = low(s[x]+s[y])
        s[y] = rotate(s[y],r)^s[x]
    }
    function round() {
        mix(0,1,13n); mix(2,3,16n); s[0]=rotate(s[0],32n)
        mix(2,1,17n); mix(0,3,21n); s[2]=rotate(s[2],32n)
    }
    const msg = Buffer.alloc(bytes.length+8-bytes.length%8)
    bytes.copy(msg)
    msg[msg.length-1] = bytes.length&255
    for (let i=0;i<msg.length;i+=8) {
        const word = msg.readBigUInt64LE(i)
        s[3] ^= word
        round()
        s[0] ^= word
    }
    s[2] ^= 255n
    round(); round(); round()
    return String(BigInt.asIntN(64,s.reduce((x,y)=>x^y)))
}
const fixed = Buffer.from(Array.from({length:16},(_,i)=>i))
function instrument() {
    fs.mkdirSync(src('本机'),{recursive:true})
    for (const dir of ['', '本机']) {
        for (const item of fs.readdirSync(path.join(kernel,dir),{withFileTypes:true})) {
            if (!item.isFile() || ['基座.qm','网基.qm'].includes(item.name) || !/\.(qm|ico)$/.test(item.name)) continue
            const p=path.join(dir,item.name)
            fs.copyFileSync(path.join(kernel,p),src(p))
        }
    }
    // 原函数用真实的进程种子。复制同一函数的纯计算部分，用固定公开测试向量作第二路对照。
    const system=fs.readFileSync(lo('系统.qm'),'utf8')
    const from=system.indexOf('函数 字典散列(a,n) {')
    const to=system.indexOf('函数 桶(p,k) {',from)
    assert(from>0 && to>from)
    const body=system.slice(from,to).replace('函数 字典散列','函数 向量散列')
        .replace(/令 k0=取\(进程\(\).*?; 令 k1=取\(进程\(\).*?\)\r?\n/,
            '令 k0='+fixed.readBigUInt64LE()+'; 令 k1='+fixed.readBigUInt64LE(8)+'\n')
    assert(!body.includes('进程()'))
    fs.appendFileSync(lo('系统.qm'),'\n'+body+`
函数 试散列(a) {
    若 长(a) 且 字节(数据(a))==33 { 返回 数文(字典散列(数据(a),长(a))) }
    返回 数文(向量散列(数据(a),长(a)))
}
`)
    const f=lo('运行库.qm')
    const before=fs.readFileSync(f,'utf8')
    const after=before.replace('返回 换字(a,256)','返回 试散列(a)').replace('返回 换字(a,512)','返回 试散列(a)')
    assert.equal(after.split('返回 试散列(a)').length,3)
    fs.writeFileSync(f,after)
    run(compiler,['铸基',f,src('基座.qm')])
    run(compiler,['铸网',src('本机'),src('网基.qm')])
    const qimo=file('测试编译器.exe')
    run(compiler,['铸具',src('开发器.qm'),qimo])
    return qimo
}
function execute(wasm,seed) {
    const out=fs.openSync(file('out'),'w'), err=fs.openSync(file('err'),'w')
    try {
        const wasi=new WASI({version:'preview1',args:['check'],returnOnExit:true,stdout:out,stderr:err})
        const imports=wasi.getImportObject()
        let instance, requests=0
        imports.wasi_snapshot_preview1.random_get=(pos,n)=>{
            assert.equal(++requests,1)
            assert.equal(n,16)
            if (!seed) return 29
            new Uint8Array(instance.exports.memory.buffer,pos,n).set(seed)
            return 0
        }
        instance=new WebAssembly.Instance(wasm,imports)
        const code=wasi.start(instance)
        assert.equal(requests,1)
        const log=fs.readFileSync(file('err'),'utf8')
        const text=fs.readFileSync(file('out'),'utf8')
        if (!seed) {
            assert.notEqual(code,0)
            assert.match(log+text,/E324/)
            assert(!text.includes('完成'))
            return
        }
        assert.equal(code,0,log)
        return text.trim().split(/\r?\n/)
    } finally { fs.closeSync(out); fs.closeSync(err) }
}
try {
    const cases = [...Array.from({length:72},(_,i)=>'Q'.repeat(i)),'契墨，春天🌱','e\u0301','é',
        ...[127,128,129,255,256,257,511,512,513,4096].map(n=>'x'.repeat(n))]
    const expect=cases.map(x=>reference(x,fixed))
    const entries=cases.map((k,i)=>[k,i])
    const tool=instrument(), srcFile=file('向量.qm'), exe=file('向量.exe'), wasm=file('向量.wasm')
    fs.writeFileSync(srcFile,`函数 测键（字：文本） → 文本 { 返回 大写（字） }
令 样本 = ${JSON.stringify(cases)}
遍历 文 在 样本 { 输出（测键（文）） }
令 键 = “!独立实例”
令 值 = 测键（键）
输出（值）
遍历 回 在 并行映射（[键，键，键，键，键，键，键，键]，测键） { 断言 回 == 值 }
令 可变 表：字典[整数] = 字典（）
遍历 j，文 在 样本 { 记入（表，文，j） }
断言 JSON（键集（表）） == JSON（排序（样本））
输出（JSON（表））
输出（“完成”）
`)
    run(tool,['构建',srcFile,exe])
    run(tool,['网编',srcFile,wasm])
    const mod=new WebAssembly.Module(fs.readFileSync(wasm))
    const random=new Set()
    for(let i=0;i<4;i++) {
        const lines=run(exe,[])
        assert.equal(lines.pop(),'完成')
        assert.deepEqual(Object.entries(JSON.parse(lines.pop())),entries)
        random.add(lines.pop())
        assert.deepEqual(lines,expect)
    }
    assert.equal(random.size,4)
    for(const seed of [fixed,Buffer.alloc(16,0x85),Buffer.alloc(16,0xff)]) {
        const lines=execute(mod,seed)
        assert.equal(lines.pop(),'完成')
        assert.deepEqual(Object.entries(JSON.parse(lines.pop())),entries)
        assert.equal(lines.pop(),reference('!独立实例',seed))
        assert.deepEqual(lines,expect)
    }
    execute(mod,null)
    console.log('通过  字典散列',cases.length,'组固定向量、4 个原生进程、3 组 WASI 种子、随机源失败、并行读取与有序枚举')
} finally { fs.rmSync(temp,{recursive:true,force:true,maxRetries:5}) }
