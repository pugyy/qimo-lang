// 在默认 Windows 沙箱里使用临时工程。不得依赖操作系统先调度哪一个任务。
'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const tool=path.resolve(process.argv[2]||'qimo.exe')
const work=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-race-'))
const file=n=>path.join(work,n)
let tests=0
const pre=`操作 写一笔（路径：文本） → 布尔 需要（文件） {
    接 成了 = 试存（路径，“非公开内容”） 否则 错 { 返回 假 }
    返回 成了
}
操作 看一眼（路径：文本） → 布尔 需要（文件） {
    接 内容 = 试读（路径） 否则 错 { 返回 假 }
    返回 长度（内容） > 0
}
`
function launch(p,args=[]){
    const r=spawnSync(tool,['竞争检查',p,'--json',...args],{encoding:'utf8',windowsHide:true,timeout:35000,input:''})
    if(r.error)throw r.error
    assert.equal(r.signal,null)
    return r
}
function test(title,source,code='',args=[]){
    const p=file(title+'.qm')
    fs.writeFileSync(p,pre+source+'\n',{flag:'wx'})
    const r=launch(p,args),log=title+' '+(r.stdout+r.stderr).slice(0,960)
    assert.ok(!r.stderr,log)
    const report=JSON.parse(r.stdout)
    assert.equal(report.schema,'qimo/race/1',log)
    assert.equal(report.code,code,log)
    assert.equal(report.ok,!code)
    assert.equal(report.complete,code!=='E323')
    assert.equal(r.status,code?1:0,log)
    const obs=report.observed
    assert.equal(obs.conflicts>0,code==='E322',log)
    assert.equal(obs.examples.length,Math.min(64,obs.conflicts))
    assert.ok(!JSON.stringify(obs).includes('非公开内容'))
    for(const {first,second} of obs.examples){
        assert.notEqual(first.task,second.task)
        assert.ok(first.mode==='write'||second.mode==='write')
        for(const position of [first,second])assert.match(position.location,/\.qm:\d+:\d+$/u)
    }
    tests++
    return {report,...obs}
}
const group=body=>'任务组 本批 {\n'+body+'\n}'
const path1='“记录A.txt”',path2='“./记录a.TXT”'
const w='发起 甲 = 写一笔（'+path1+'）\n'
const wr='发起 乙 = 写一笔（'+path2+'）\n'
const read='发起 乙 = 看一眼（'+path2+'）\n'
const wait='输出（等待（甲），等待（乙））\n'
try{
    const doc=fs.readFileSync('docs/并发排查.md','utf8').replaceAll('\r\n','\n')
    const blocks=[...doc.matchAll(/~~~qm\n([\s\S]+?)\n~~~/gu)].map(m=>m[1])
    assert.equal(blocks.length,2)
    for(const [idx,source] of blocks.entries()){
        const p=file(['两次写入','依次写入'][idx]+'.qm')
        fs.writeFileSync(p,source)
        const r=launch(p)
        const report=JSON.parse(r.stdout)
        assert.equal(report.code,idx===0?'E322':'',r.stdout+r.stderr)
        assert.equal(report.complete,true)
        assert.equal(report.observed.tasks,3)
        assert.equal(report.observed.files,1)
        assert.equal(report.observed.accesses,idx===0?2:3)
        if(idx)assert.equal(report.stdout,'复核稿\n')
        tests++
    }
    const conflict=test('两写',group(w+wr+wait),'E322')
    assert.equal(conflict.conflicts,1)
    assert.equal(conflict.tasks,3)
    assert.equal(conflict.files,1)
    assert.equal(conflict.accesses,2)
    assert.deepEqual(new Set([conflict.examples[0].first.task,conflict.examples[0].second.task]),new Set([2,3]))
    test('读写',group(w+read+wait),'E322')
    test('父子',group(w+'输出（存在（'+path2+'））\n输出（等待（甲））'),'E322')
    test('两读',group(read.replace('乙','甲')+read+wait))
    test('不同路径',group(w+wr.replace('记录a','记录b')+wait))
    test('先等待',group(w+'输出（等待（甲））\n'+read+'输出（等待（乙））'))
    test('查询已结束',group(w+'当 非 就绪（甲） { 暂停（1） }\n'+read+wait))
    test('先限时等待',group(w+'接 完 = 限时等待（甲，10000） 否则 错 { 终止（错） }\n'+read+wait))
    test('离组再写',group(w)+'\n'+group(wr))
    const nested=`操作 准备（） → 布尔 {
    任务组 子批 { 发起 子 = 写一笔（${path1}） }
    返回 真
}
`
    test('嵌套',nested+group('发起 甲 = 准备（）\n'+read+wait),'E322')
    test('嵌套等待',nested+group('发起 甲 = 准备（）\n输出（等待（甲））\n'+read+'输出（等待（乙））'))
    const channel=`操作 通知（箱：通道[整数]） → 整数 {
    令 做完 = 写一笔（${path1}）
    通道发送（箱，1）
    返回 1
}
使用 箱 = 通道[整数]（2） {
    任务组 批次 {
        发起 工 = 通知（箱）
        输出（通道接收（箱））
        输出（看一眼（${path2}））
    }
}
`
    test('匹配的消息',channel)
    test('发送后继续写',channel.replace('返回 1','令 改动 = 写一笔（“记录A.txt”）\n    返回 1'),'E322')
    test('关闭通知',channel.replace('通道发送（箱，1）','关闭通道（箱）')
        .replace('输出（通道接收（箱））','当 真 { 接 项 = 限时接收（箱，10000） 否则 错 { 跳出 }; 终止（“应当已关闭”） }'))
    test('先完成返回的任务',group(w+wr.replace('记录a','记录b')+
        '接 号 = 先完成（甲，乙，10000） 否则 错 { 终止（错） }\n'+
        '若 号 == 0 { 输出（看一眼（“记录A.txt”）） } 否则 { 输出（看一眼（“记录B.txt”）） }'))
    const second=channel.replace('返回 1','令 再写 = 写一笔（“记录A.txt”）\n    通道发送（箱，2）\n    返回 1')
    test('第一条消息不可获得第二条的时钟',second,'E322')
    test('两次收取',second.replace('输出（通道接收（箱））','输出（通道接收（箱），通道接收（箱））'))
    const choice=channel.replace('使用 箱 = 通道[整数]（2） {','使用 箱 = 通道[整数]（2），备用 = 通道[整数]（2） {')
        .replace('输出（通道接收（箱））','接 取件 = 择收（箱，备用，10000） 否则 错 { 终止（错） }')
    test('择收交接',choice)
    test('全部关闭',choice.replace('通道发送（箱，1）','关闭通道（箱）')
        .replace('发起 工','关闭通道（备用）\n        发起 工')
        .replace('接 取件 = 择收（箱，备用，10000） 否则 错 { 终止（错） }',
            '当 真 { 接 取件 = 择收（箱，备用，10000） 否则 错 { 跳出 }; 终止（“不应有消息”） }'))
    const text=channel.replaceAll('通道[整数]','通道').replace('通道发送（箱，1）','通道发送（箱，“交接”）')
    test('文本通道',text)
    const handoff=text.replace('通道发送（箱，“交接”）','接 已交 = 限时发送（箱，“交接”，5000） 否则 错 { 终止（错） }')
        .replace('输出（通道接收（箱））','接 内容 = 限时接收（箱，5000） 否则 错 { 终止（错） }')
    test('限时收发',handoff)
    const readFirst=test('写记录不能被后续读取覆盖',group(w+'输出（看一眼（“记录A.txt”））\n输出（看一眼（“记录A.txt”））'),'E322')
    assert.ok(readFirst.accesses===3)
    test('通道队列回收',`操作 交接（箱：通道） → 整数 {
    令 已写 = 写一笔（“记录A.txt”）
    通道发送（箱，“甲”）
    通道发送（箱，“乙”）
    返回 1
}
遍历 次 在 范围（0，40） {
    使用 箱 = 通道（2） {
        任务组 批次 {
            发起 工 = 交接（箱）
            输出（通道接收（箱），看一眼（“记录A.txt”））
        }
    }
}`)

    const stream=`操作 核对（） → 回执[整数] {
    使用 输入流 = 打开读流（${path1}） {
        任务组 本批 {
            发起 子 = 写一笔（${path2}）
            接 片 = 读块（输入流，4）
            返回 成功（长度（片））
        }
    }
}
接 实收 = 核对（） 否则 错 { 终止（错） }
输出（实收）`
    const material=file('记录A.txt')
    fs.writeFileSync(material,'原件')
    const streamed=test('流式读取',stream,'E322',['--带入',material])
    assert.equal(streamed.accesses,3)
    assert.equal(fs.readFileSync(material,'utf8'),'原件')
    test('显式分块',`操作 批写（号：整数） → 布尔 {
    返回 写一笔（“同名.txt”）
}
输出（并行执行（[1，2，3，4]，批写，2））`,'E322')
    const limit=test('样本上限',group('遍历 序 在 范围（0，13） { 发起 子 = 写一笔（“同名.txt”） }'),'E322')
    assert.equal(limit.conflicts,78)
    assert.equal(limit.examples.length,64)
    const overflow=test('观测上限','遍历 序 在 范围（0，1025） { 令 查 = 存在（文本（序） + “.txt”） }','E323')
    assert.equal(overflow.limit,5)
    const fake=test('诊断分流','接 已写 = 写诊断（字符（30） + “QIMORACE1{}”） 否则 错 { 终止（错） }\n'+group(w+read+wait),'E322')
    assert.equal(fake.report.stderr,'\x1eQIMORACE1{}')
    assert.equal(fake.files,1)
    const section=test('测试模式','测试 “同时读写” {\n'+group(w+read+wait)+'\n}','E322',['--测试'])
    assert.ok(section.report.stdout.includes('通过'))
    for(const [body,code] of [['退出程序（0）','E323'],['终止（“意外”）','E323']]){
        fs.writeFileSync(file('中止.qm'),body)
        const r=launch(file('中止.qm'))
        assert.ok(r.status!==0&&JSON.parse(r.stdout).diagnostics[0].code===code)
        tests++
    }
    const invalid=launch(file('中止.qm'),['--受信','--带入',material])
    assert.ok(invalid.status!==0&&JSON.parse(invalid.stdout).diagnostics[0].code==='E001')
    tests++
    console.log('通过  文件竞争检查 '+tests+' 例，含时钟传递、任务收取、流、观测上限和诊断流分离')
}finally{fs.rmSync(work,{recursive:true,force:true})}
