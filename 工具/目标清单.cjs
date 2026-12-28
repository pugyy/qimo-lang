// 由实际运行目录生成文档。新增受限入口必须给出对应的工作方式。
'use strict'
const fs=require('node:fs')
const assert=require('node:assert/strict')
const target='docs/目标清单.md'
const [catalog,op='--check']=process.argv.slice(2)
assert(catalog && ['--write','--check'].includes(op),'用法 node 工具/目标清单.cjs catalog.json [--check|--write]')
const report=JSON.parse(fs.readFileSync(catalog))
assert.equal(report.schema,'qimo/platform/2')
const commands={
    '密封清单.qm':'',
    '分块复制.qm':'--带入 packages/index.qsig --取回 副本.bin 结果.bin -- index.qsig 副本.bin',
    '制印.qm':'--超时 100000 --取回 方印.ico 新印.ico -- 方印.ico',
    '寄单':'--带入 示例/寄单/订单.csv --取回 明细.csv 新明细.csv -- 订单.csv 明细.csv',
    '并行盘点.qm':'--带入 示例/分块复制.qm --带入 示例/账本/规则.qm -- 规则.qm 分块复制.qm',
    '权限清单.qm':'--带入 示例/分块复制.qm --带入 示例/账本/规则.qm',
    '账本':'--带入 示例/账本/明细.txt --取回 汇总.json 新汇总.json -- 明细.txt 汇总.json',
    '进货核对.qm':'',
    '销售汇总.qm':'--带入 示例/销售样表/1月.xlsx --带入 示例/销售样表/2月.xlsx --取回 销售汇总.xlsx 结果.xlsx -- 1月.xlsx 2月.xlsx',
    '隔离.qm':'--取回 盒内.txt 结果.txt'
}
const routes={
    '两路加工.qm':'保留来件编号，用两个列表模拟分配和回收。用测试检查每项只计一次，真正的通道竞争仍在 Windows 测。',
    '书架.qm':'先将库中书目读成列表，再对导出的值执行查询和统计。持久化与参数绑定在数据库端测。',
    '任务组.qm':'无副作用的工作可用纯函数任务组。消息到达、定时及关闭通道需单独的宿主测试。',
    '借墨':'窗口和 SQLite 由桌面版承载。各随行版可先运行 `示例/整单出借.qm` 的库存与失败还原，再核对 `示例/小书房` 的借期规则。',
    '借期服务.qm':'用 `qimo 测试 示例/借期服务.qm` 先核对借期和依据，把端口与连接交给宿主。',
    '原生核价.qm':'改由 `示例/核价.qm` 或 `示例/进货核对.qm` 测金额计算，单独在窗口中复核控件事件。',
    '回声.qm':'把待回送的文本从参数传入，核对 UTF-8 结果。收发与关闭要用真实连接另测。',
    '异步回声.qm':'将请求和回复记录成脱敏的输入序列，比较消息内容。连接中止和资源释放要在网络端验证。',
    '日常库.qm':'用固定的秒数调用 `日期格式` 和 `解析日期`。临时文件生命周期需要桌面版的删除权限。',
    '消息流水线.qm':'把带类型的通知先写成列表，按相同顺序折叠到库存。多生产者交错仍需通道测试。',
    '网页.qm':'宿主完成 HTTPS 交换，把去除敏感信息的响应正文通过标准输入送给解析代码。',
    '行笺':'用 `qimo 测试 示例/行笺` 检查状态转换。时钟由参数传入，窗口和原目录存档在桌面版核对。',
    '调拨.qm':'先核对两个库位的数量守恒，用 `失败还原` 保护值参数。真正的扣减与回滚还要在数据库事务内测。',
    '限时比价.qm':'用固定报价和到达时间列表验证选择策略。真实等待、取消和超时保留在支持时钟的宿主。',
    '隔离.qm':'测试断言当前程序路径可查询。内存文件区没有宿主程序路径，改用主程序验证新建和读取。',
    '馆藏盘点.qm':'按列名导出记录，在终端核对单位、缺项和数量。SQLite 返回列及 BLOB 绑定单独核验。'
}
const docs=[]
const code=s=>'`'+s+'`'
const line=(...s)=>docs.push(...s)
const names=new Map(), files=[],desktop=[]
for(const r of report.rows){
    const name=r.source.replace(/^示例\//,'')
    const test=r.entry==='tests'
    if(!names.has(r.source))names.set(r.source,{})
    const pair=names.get(r.source)
    assert(!pair[r.entry])
    const link='['+r.source+'](../'+r.source+')'
    const entry=test?'测试':'主程序'
    if(r.wasmSHA256){
        assert.match(r.wasmSHA256,/^[0-9a-f]{64}$/)
        pair[r.entry]=r.failure?'预期 '+r.failure:'终端'
        continue
    }
    assert.match(r.unavailable,/E305/)
    if(Object.hasOwn(commands,name)&&(!test||name==='并行盘点.qm'||name==='密封清单.qm')){
        assert(r.memoryBoxPermissionsOK)
        const args=test?'--测试':commands[name]
        files.push('| '+link+' · '+entry+' | '+code(('qimo 沙箱 '+r.source+' '+args).trim())+' |')
        pair[r.entry]='随行沙箱'
    }else{
        assert(routes[name],r.source+' '+entry+' 尚缺替代路径')
        const trust=r.appContainerPermissionsOK?'':' --受信'
        const command='qimo '+(test?'测试':'运行')+trust+' '+r.source
        desktop.push('| '+link+' · '+entry+' | '+r.permissions+' | '+code(command)+' | '+routes[name]+' |')
        pair[r.entry]=trust?'本机授权':'原生沙箱'
    }
}
assert.equal(files.length+desktop.length,report.excluded)
assert.equal(report.rows.length,report.built+report.excluded)
line('# 一个项目可以在哪些地方运行？','',
    '这份清单来自 [逐入口编译和运行](../工具/跨平台验收.cjs)。'+names.size+' 份源码或项目共 '+report.rows.length+' 个入口，主程序和测试分开统计。','',
    '| 范围 | 入口数 | 验证方式 |','|---|---:|---|',
    '| 终端 | '+report.built+' | 对照 Windows 原生、WASI、Linux x64、Linux ARM64 和 macOS ARM64 的运行结果，包含预期失败 |',
    '| 随行沙箱 | '+files.length+' | 用各平台随行版和 Windows 原生版的 `沙箱` 核对文件读写或调用系统密码服务 |',
    '| Windows 原生 | '+desktop.length+' | 使用原生沙箱或在审查源码后显式授权。下面逐项列出拆分办法 |','',
    '终端目标需要参数、标准流、退出和运行库随机源。自建 WASI 宿主须提供 random_get。带文件效果的程序可直接选择随行沙箱，不会因此获得普通 WASI 的文件权限。独立运行生成的 ELF、Mach-O 或 EXE 时，由操作系统决定权限。','',
    '运行 `qimo 目标 项目 --json` 查看自己的程序。`wasiPermissionsOK`、`memoryBoxPermissionsOK` 和 `appContainerPermissionsOK` 只表示能力集合通过，链接与运行还要核对具体操作、输入和配额。','',
    '## 需要隔离文件或密码服务时','',
    '使用[隔离文件区](隔离文件.md)或[密码服务](密码服务.md)。在工具所在目录运行，按平台将命令开头换成 `./qimo` 或 `.\\qimo.exe`。取回前请确认目标文件名未被占用。','',
    '| 入口 | 可用命令 |','|---|---|',...files,'',
    '## 需要 Windows 原生能力时','',
    '以下命令只用于自己已审阅过的示例。`--受信` 按当前用户权限运行，可能出现窗口、网络请求或文件写入。表中替代做法用于把计算移到其他平台，涉及系统资源的验收仍要单独做。','',
    '| 入口 | 效果 | Windows 原生命令 | 迁移或拆分 |','|---|---|---|---|',...desktop,'',
    '## 全部入口','',
    '“终端”表示本次实际编译并执行。`E301` 是故意写错保证的反例。“—”表示只有规则声明，没有单独测试入口。','',
    '| 源码或项目 | 主程序 | 测试 |','|---|---|---|')
for(const [name,pair] of names)line('| ['+name+'](../'+name+') | '+pair.main+' | '+(pair.tests||'—')+' |')
line('', '清单由 [目标清单.cjs](../工具/目标清单.cjs) 读取 `catalog.json` 生成。[如何复核](验证.md)。','')
const result=docs.join('\n')
if(op==='--write')fs.writeFileSync(target,result)
else assert.equal(fs.readFileSync(target,'utf8'),result,'目标清单与实际结果不一致')
console.log('目标清单',report.built,'个终端入口',files.length,'个随行沙箱入口',desktop.length,'个 Windows 原生入口')
