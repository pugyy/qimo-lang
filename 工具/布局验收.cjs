// 用 Windows 自举编译器验收低层常量、布局和字段迁移。所有试验都在新建的临时源码副本中完成。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const compiler = path.resolve(process.argv[2] || 'qmcc.exe')
const source = path.resolve(process.argv[3] || '内核')
const root = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-layout 布局-'))
const file = f => path.join(root,f)
const src = f => file('内核/'+f)
const low = f => src('本机/'+f)
const read = f => fs.readFileSync(f,'utf8')
function run(tool,args,fail) {
    const r = spawnSync(tool,args,{windowsHide:true,encoding:'utf8',timeout:120000,maxBuffer:2<<20})
    if (r.error) throw r.error
    const out = (r.stdout+r.stderr).replaceAll('\r\n','\n').trim()
    const desc = args.join(' ')+'\n'+out.slice(0,1100)
    assert.equal(r.signal,null,desc)
    if (fail) {
        assert.ok(r.status>0 && out.includes('[E510]') && fail.test(out),desc)
        assert.ok(!fs.existsSync(args.at(-1)),desc)
    } else assert.equal(r.status,0,desc)
    return out
}
function cast(name,dir=low(''),fail) {
    const native = file(name+'基座.qm'), web = file(name+'网基.qm')
    run(compiler,['铸基',path.join(dir,'运行库.qm'),native],fail)
    run(compiler,['铸网',dir,web],fail)
    return [native,web]
}
function rejects() {
    const dir = file('反例')
    fs.mkdirSync(dir)
    const input = path.join(dir,'运行库.qm'), web = path.join(dir,'网台.qm')
    fs.writeFileSync(web,'函数 网例() { 返回 1 }\n')
    const bad = [
        ['常量 额 = 1\n常量 额 = 2',/重名/],
        ['常量 额 = 1\n布局 额 { 首 }',/重名/],
        ['布局 甲 { 首, 首 }',/重名/],
        ['布局 甲 { 容量 }',/保留/],
        ['常量 取 = 0',/保留/],
        ['常量 GetStdHandle = 0',/保留/],
        ['布局 甲 { }',/不能为空/],
        ['布局 甲(8) { 首, 尾 }',/超出容量/],
        ['布局 甲(9) { 首 }',/8 字节/],
        ['布局 甲 { 首[0] }',/槽数/],
        ['布局 甲 { 首[-1] }',/槽数/],
        ['布局 甲 { 首[1152921504606846975], 尾 }',/溢出/],
        ['常量 额 = 9223372036854775807 + 1',/溢出/],
        ['常量 额 = -9223372036854775808 - 1',/溢出/],
        ['常量 额 = -9223372036854775808 * -1',/溢出/],
        ['常量 额 = 4611686018427387904 * 2',/溢出/],
        ['常量 额 = 另额\n常量 另额 = 1',/先声明/],
        ['常量 额 = 1 / 2',/只支持/],
        ['常量 额 = '+'- '.repeat(52)+'2',/过深/],
        ['断言 1 == 2',/断言不成立/],
        ['断言 1 < 2 < 3',/一次比较/],
        ['布局 甲 { 首 尾 }',/逗号或换行/],
        ['布局 甲 { 大小 }',/保留/],
        ['布局 甲 { 首 }\n函数 验() { 返回 甲.错 }',/未知本机布局字段/],
        ['布局 甲 { 首 }\n函数 验() { 返回 甲 }',/完整布局字段/],
        ['常量 额 = 1\n函数 额() { 返回 0 }',/重名/],
        ['函数 验(额) { 返回 额 }\n常量 额 = 1',/冲突/],
        ['常量 额 = 1\n函数 验() { 令 额=0 }',/冲突/],
        ['函数 验(a,a) { 返回 a }',/重复/],
        ['常量 额 = 1\n函数 验() { 额=2 }',/只读/],
        ['布局 甲 { 首 }\n函数 验() { 返回 址(甲.首) }',/冲突/]
    ]
    for (const [i,[body,fail]] of bad.entries()) {
        fs.writeFileSync(input,body+'\n')
        cast('拒绝'+i,dir,fail)
    }
    fs.writeFileSync(input,'常量 本机额 = 8\n函数 同名(x) { 返回 x }\n')
    fs.writeFileSync(web,'常量 本机额 = 16\n')
    run(compiler,['铸网',dir,file('宿主重名.qm')],/重名/)
    fs.writeFileSync(web,'函数 同名() { 返回 0 }\n')
    run(compiler,['铸网',dir,file('宿主错参.qm')],/参数个数/)
    fs.writeFileSync(web,'函数 同名(a) { 返回 a }\n函数 同名(b) { 返回 b }\n')
    run(compiler,['铸网',dir,file('宿主重复覆盖.qm')],/重名/)
    console.log('通过  两个后端均拒绝',bad.length,'类无效声明，另核对 3 类网端冲突')
}
function copySources() {
    fs.mkdirSync(low(''),{recursive:true})
    for (const sub of ['','本机']) {
        for (const entry of fs.readdirSync(path.join(source,sub),{withFileTypes:true})) {
            const name = entry.name
            if (!entry.isFile() || ['基座.qm','网基.qm'].includes(name)) continue
            if (!name.endsWith('.qm') && name!=='契墨印.ico') continue
            fs.copyFileSync(path.join(source,sub,name),src(path.join(sub,name)))
        }
    }
}
function valid() {
    const first = cast('原')
    const defs = read(low('布局.qm')), runtime = read(low('运行库.qm')), web = read(low('网台.qm'))
    const extra = `
常量 检查宽 = (2 + 3) * 2 - 2
常量 检查负 = -9223372036854775808
布局 甲册(检查宽 * 8) { 首, 中[5], 尾, 末 }
布局 乙册 { 首, 末 }
常量 检查偏 = 机态.参数 + 甲册.末 + 乙册.末 - 甲册.容量
常量 网检偏 = 机态.参数 + 甲册.容量 - 甲册.大小
断言 检查负 < -1
断言 甲册.首 == 0
断言 甲册.尾 == 48
断言 甲册.大小 == 64
断言 乙册.容量 == 16
断言 检查偏 == 机态.参数
`
    fs.writeFileSync(low('布局.qm'),defs+'\n'+extra)
    assert.ok(runtime.includes('机态.参数') && web.includes('机态.参数'))
    fs.writeFileSync(low('运行库.qm'),runtime.replaceAll('机态.参数','检查偏'))
    fs.writeFileSync(low('网台.qm'),web.replaceAll('机态.参数','网检偏'))
    const equivalent = cast('同义')
    for (const [i,f] of first.entries())
        assert.ok(fs.readFileSync(f).equals(fs.readFileSync(equivalent[i])),f+' 常量代入后字节变化')
    console.log('通过  数组、限定名、负数、容量和常量表达式代入后两套运行库逐字节一致')

    // 同时移动参数、源位置和 TLS 槽。运行纯任务才能覆盖 Win64 全局() 的线程索引寻址。
    // 两个负常量都要进入实际寻址指令，若误用 32 位零扩展，参数读取会失败。
    const signed = '(机态.参数 + 调负 + 1 + 调极 + 9223372036854775807 + 1)'
    fs.writeFileSync(low('运行库.qm'),runtime.replaceAll('机态.参数',signed))
    fs.writeFileSync(low('网台.qm'),web.replaceAll('机态.参数',signed))
    const moved = defs.replace('参数, 源位置','源位置, 参数').replace('线程索引, 线程锁','迁移槽, 线程索引, 线程锁')
    assert.ok(moved.includes('源位置, 参数') && moved.includes('迁移槽, 线程索引'))
    fs.writeFileSync(low('布局.qm'),moved+'\n常量 调负 = -1\n常量 调极 = -9223372036854775808\n')
    const next = cast('迁移')
    for (const [i,f] of next.entries()) {
        assert.ok(!fs.readFileSync(f).equals(fs.readFileSync(first[i])),f+' 重排未生效')
        fs.copyFileSync(f,src(i===0?'基座.qm':'网基.qm'))
    }
    const dev = file('新开发器.exe'), sample = file('调用.qm')
    run(compiler,['铸具',src('开发器.qm'),dev])
    fs.writeFileSync(sample,`函数 倍数（值：整数） → 整数 { 返回 值 * 2 }
令 名 = 参数（）
输出（名[0]，长度（名））
任务组 本批 {
    发起 甲 = 倍数（21）
    输出（等待（甲））
}
输出（名[1]）
`)
    const exe = file('测试.exe'), wasm = file('测试.wasm')
    run(dev,['构建',sample,exe])
    run(dev,['网编',sample,wasm])
    const args = ['位置已变','参数仍在']
    const expected = '位置已变 2\n42\n参数仍在'
    assert.equal(run(exe,args),expected)
    const runner = "const {WASI}=require('node:wasi');const w=new WASI({version:'preview1',args:process.argv.slice(1)});" +
        "const mod=new WebAssembly.Module(require('node:fs').readFileSync(process.argv[1]));" +
        "process.exitCode=w.start(new WebAssembly.Instance(mod,{wasi_snapshot_preview1:w.wasiImport}))"
    assert.equal(run(process.execPath,['--no-warnings','-e',runner,wasm,...args]),expected)
    console.log('通过  改变进程字段和线程索引，重编开发器，Win64 与 WASI 参数、任务、输出一致')
}
try {
    rejects()
    copySources()
    valid()
} finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
}
