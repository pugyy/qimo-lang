'use strict'
// Compare selected results, never the wrapper messages or a host path.
// Every attempted export targets a fresh file in a test-owned directory.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const assert = require('node:assert/strict')
const tool = path.resolve(process.argv[2])
const dest = process.argv[3]
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qimo-box-'))
const report = {schema:'qimo/sandbox/1',results:{},failures:[]}
const digest = data => createHash('sha256').update(data).digest('hex')
function temp(name,bytes) {
    const p = path.join(scratch,name)
    if (bytes !== undefined) fs.writeFileSync(p,bytes,{flag:'wx'})
    return p
}
let calls = 0
function run(src,options,ok=true) {
    const proc = spawnSync(tool,['沙箱',src,...options],{encoding:'utf8',windowsHide:true,timeout:150000,maxBuffer:8<<20})
    if(proc.error) throw proc.error
    calls++
    const text = (proc.stdout + proc.stderr).replaceAll('\r\n','\n')
    assert.equal(proc.signal,null)
    assert(ok ? proc.status===0 : proc.status>0, [path.basename(src),...options].join(' ')+'\n'+text.slice(0,700))
    return text
}
function saved(src,files,out,args,validate) {
    const result = temp(out)
    const log = run(src,['--超时','100000',...files.flatMap(f=>['--带入',f]),'--取回',out,result,'--',...args])
    const value = fs.readFileSync(result)
    validate(value,log)
    report.results[out] = {bytes:value.length,sha256:digest(value)}
}
function fail(key,src,options,rx) {
    const log = run(src,options,false)
    assert.match(log,rx)
    report.failures.push(key)
}
try {
    const demo='示例/隔离.qm', list='示例/并行盘点.qm'
    saved(demo,[],'盒内.txt',[],b=>assert.equal(b.toString(),'临时内容'))
    const input = Buffer.alloc(1024*1024+259)
    for(let i=0;i<input.length;i++) input[i]=(i*31+(i>>>8))&255
    const original = temp('输入.bin',input)
    saved('示例/分块复制.qm',[original],'拷贝.bin',['输入.bin','拷贝.bin'],b=>assert.equal(digest(b),digest(input)))
    const invoice = temp('进货.csv','品名,实付[元],单价[元/件],说明,数量[件]\n墨水,25.50,8.50,,3\n笔记本,17.00,4.245,次日到货,4\n')
    saved('示例/进货核对.qm',[invoice],'核对.xlsx',['进货.csv','UTF-8','核对.xlsx'],(b,log)=>{
        assert.match(log,/笔记本 应付 16.98元 差额 0.02元/)
        assert.equal(b.readUInt32LE(0),0x04034b50)
    })
    saved('示例/销售汇总.qm',['示例/销售样表/1月.xlsx','示例/销售样表/2月.xlsx'],'销售汇总.xlsx',['1月.xlsx','2月.xlsx'],
        b=>assert.equal(digest(b),'32e7643c90c99b5be21f5806ef956fac7d73d276c56349c6d77efb31f7c79968'))
    saved('示例/寄单',['示例/寄单/订单.csv'],'计费明细.csv',['订单.csv','计费明细.csv'],b=>assert.match(b.toString(),/A002,0,会员满 50 元免邮/))
    saved('示例/账本',['示例/账本/明细.txt'],'总.json',['明细.txt','总.json'],
        b=>assert.deepEqual(JSON.parse(b),{交通:1500,餐饮:2690,书籍:4500}))
    saved('示例/制印.qm',[],'方印.ico',['方印.ico'],b=>assert.equal(digest(b),digest(fs.readFileSync('内核/契墨印.ico'))))
    const source = temp('单行.qm','甲🙂\n')
    const files = ['--带入',source,'--带入','示例/分块复制.qm']
    const names = run('示例/权限清单.qm',files).split('\n').filter(x=>x.endsWith('.qm')).sort()
    assert.deepEqual(names,['分块复制.qm','单行.qm'])
    const lines = run(list,[...files,'--','单行.qm','分块复制.qm']).split('\n').filter(x=>x.includes('.qm,'))
    assert.equal(lines.length,2)
    assert.equal(lines[0],'单行.qm,1,8,'+digest(fs.readFileSync(source)))
    assert.match(lines[1],/^分块复制\.qm,\d+,\d+,[a-f0-9]{64}$/)
    report.ordered = lines
    assert.match(run(list,['--测试']),/没有文件时返回空清单/)
    fail('首错下标',list,[...files,'--','单行.qm','未带入.qm','另一个.qm'],/第 2 项\s+未带入.qm/)
    const mixed = temp('按序.qm',`权限（文件）
操作 取字（名：文本） → 文本 需要（文件） { 返回 读取（名） }
令 内容 = 并行执行（[“单行.qm”，“单行.qm”]，取字，3）
断言 长度（内容） == 2 且 内容[0] == 内容[1]
写入（“备注.txt”，内容[1]）
写入（“备注.txt”，“本单”）
接 改 = 改名（“备注.txt”，“交付.txt”） 否则 错 { 终止（错） }
断言 改 且 文件种类（“交付.txt”） == “文件” 且 非 存在（“备注.txt”）
`)
    saved(mixed,[source],'交付.txt',[],b=>assert.equal(b.toString(),'本单'))
    const empty = temp('空.qm','权限（文件）\n写入（“零字节.txt”，“”）\n')
    saved(empty,[],'零字节.txt',[],b=>assert.equal(b.length,0))
    const refuse = temp('尚未交付.txt')
    const take = ['--取回','盒内.txt',refuse]
    const stop = temp('先写后错.qm','权限（文件）\n写入（“盒内.txt”，“不应取回”）\n终止（“本次取消”）\n')
    const busy = temp('已撤销.qm',`权限（文件）
操作 暂写（） → 回执[整数] 需要（文件） {
    使用 流 = 新建写流（“盒内.txt”） {
        接 已写 = 写块（流，字节串（[0，1，255]））
        返回 成功（已写）
    }
}
接 数量 = 暂写（） 否则 错 { 终止（错） }
断言 数量 == 3 且 非 存在（“盒内.txt”）
`)
    const spin = temp('超时.qm','权限（文件）\n写入（“盒内.txt”，“不应取回”）\n当 真 { }\n')
    fail('非零退出',stop,take,/本次取消/)
    fail('放弃写流',busy,take,/E305/)
    fail('超时',spin,[...take,'--超时','500'],/超时|E305/)
    fail('越界',demo,['--取回','../盒内.txt',refuse],/E305/)
    fail('重名带入',demo,['--带入',source,'--带入',source,...take],/E305/)
    fail('重复取回',demo,[...take,...take],/E305/)
    fail('不存在',demo,['--取回','没有.txt',refuse],/E305/)
    fail('已存在',demo,['--取回','盒内.txt',source],/E305/)
    fail('无网络','示例/网页.qm',take,/E305/)
    fail('无窗口','示例/原生核价.qm',take,/E305/)
    const huge = temp('超额.bin',Buffer.alloc((16<<20)+1))
    fail('超过容量',demo,['--带入',huge,...take],/E305/)
    assert.equal(fs.existsSync(refuse),false)
    assert.equal(fs.readFileSync(source,'utf8'),'甲🙂\n')
    assert.equal(digest(fs.readFileSync(original)),digest(input))
    assert(!fs.readdirSync(scratch).some(f=>f.startsWith('.qimo-')))
    report.calls=calls
    if(dest) fs.writeFileSync(dest,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    console.log('文件区通过',calls,'次隔离调用，取回',Object.keys(report.results).length,'份成品，按序盘点和',report.failures.length,'种失败路径')
} finally { fs.rmSync(scratch,{recursive:true,force:true,maxRetries:4}) }
