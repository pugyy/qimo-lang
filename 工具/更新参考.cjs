// 从本次编译的契墨工具读取词目、前端签名、双语错误和每个官方扩展的公开约定。
// 这里仅维护章节顺序。新增或移除词目必须显式决定所属章节，防止帮助漏项。
'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const [program,mode='--check',generated,...extra]=process.argv.slice(2)
if(!program || extra.length || !['--write','--check'].includes(mode))
    throw Error('node 工具/更新参考.cjs qimo.exe [--check|--write] [自举后的内核目录]')
const root=path.resolve(__dirname,'..')
const tool=path.resolve(program)
const resolve=name=>path.join(root,name)
const read=name=>fs.readFileSync(resolve(name),'utf8').replaceAll('\r\n','\n')
const sha=contents=>createHash('sha256').update(contents).digest('hex')
const exec=(...args)=>execFileSync(tool,args,{cwd:root,encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:4<<20})
const ask=(...args)=>JSON.parse(exec('说明',...args,'--json'))
const chapters={
    '声明与作用域':'引入 私有 常量 令 可变 函数 操作 函数值 绑定 函 返回 结构 枚举 成员 试枚举 联合 分支 布尔 空 权限 测试权限 铭牌 为 需要 文件 终端 网络 窗口 时钟 删除 进程 密码服务 版本 作者 版权 说明 图标',
    '分支与错误处理':'若 否则 当 遍历 跳出 继续 分辨 回执 成功 失败 接 可选 有值 缺值 已填 取或 使用 终止 退出程序 真 假 非 且 或 在',
    '契约与测试':'要求 保证 原值 结果 失败时 失败还原 失败原因 断言 测试 穷举 穷举分区 边界 随机',
    '规则与流程':'规则 判表 任意 依据 反推 随 不增 不减 不变 每步变化不超过 流程 可做 推进 已结束 最短路径 则 因 据 满 未满 超过 至多 至 约定 起点 终点 经',
    '数值与单位':'单位 数量 整数 是整数 试整数 整除 绝对值 小数 试小数 小数位型 定点 试定点 定点文本 舍入 约乘 约除 分摊 精度 按刻度 试刻度 人民币 解析金额 折后分 换算时间 换算距离',
    '列表与字典':'列表 字典 长度 范围 追加 置 插入 移除 弹出 扩入 清空 更新 改写 查项 查键 取值 记入 键集 子列 拼列 铺开 排序 映射 归并 筛选 试映射',
    '文本与中文处理':'文本 字符 码点 字节长度 分行 分割 拼接 截取 包含 开头 结尾 替换 去空白 大写 小写 转拼音 分词 转简体 转繁体 正则匹配 正则查找 正则替换',
    '日期与时间':'当前时间 时间戳 计时 解析日期 日期格式 中文日期 日期加天 暂停',
    '字节与编码':'字节串 字节列表 子字节串 查字节 拼字节串 编码UTF8 解码UTF8 编码文本 解码文本 大端读取 大端编码 小端读取 小端编码 十六编码 十六解码 解析十六 Base64编码 Base64解码 字节摘要 SHA256 HMAC256 安全随机 密封 开封 压缩文本 解压文本 压缩字节 解压字节',
    '表格与数据交换':'读表 读表为 制表 表格化 从 分组汇总 读工作簿 合并工作簿 写工作簿 JSON 校验JSON 解码 取JSON 取JSON文本 生成压卷 读取压卷 中 按 汇总 升序 降序',
    '终端与程序':'输出 写出 写诊断 标准输入 读入块 输入 输入行 参数 程序路径 运行工具 诊断格式 主动回收 内存统计',
    '文件与目录':'绝对路径 合并路径 路径目录 路径文件 数据目录 临时文件 存在 文件种类 文件摘要 建目录 列目录 读取 试读 试读原文 试读字节 写入 试建 试建字节 写字节 试存 比较保存 改名 删除文件',
    '文件流':'读流 写流 读二进制 新建二进制 打开读流 新建写流 流大小 定位读流 读块 读定长 写块 关闭读流 完成写入 放弃写入',
    '数据库':'数据库 打开库 关库 绑定SQL SQL值 执行SQL 查询SQL 查询为 查询流 游标 下一行 事务 开始事务 提交事务 回滚事务',
    '并行与任务':'并行度 并行映射 并行试映射 并行归并 并行执行 并行试执行 任务组 任务 发起 等待 就绪 限时等待 先完成 取消 限时',
    '通道':'通道 通道发送 通道接收 限时发送 限时接收 关闭通道 择发 择收 到件',
    '网络':'连接 连接到 本机监听 监听器 监听端口 接受连接 发送字节 接收块 接收定长 发送行 接收行 断开 停止监听 网址编码 网址解码 网页请求 网页响应 网页读取 公网读取 严格下载 网页提交 网页来信 接收请求 回复请求',
    '窗口与控件':'原生窗口 可调窗口 开窗 控件 面板 取窗 记窗 取控件 设控件 启用控件 显示控件 移动控件 控件样式 设标题 窗口主题 窗口尺寸 窗口计时 聚焦 拦截关闭 关闭窗口 快捷键 选文件 询问 可展示',
    '编辑器与词法':'光标 光标词 命中词 定位字节 定位编号 定位行 定位行列 定位集合 标记行号 查找下一处 核括号 闭合位 帧槽数 源码行 编辑替换 滚至末行 词元行 词元页 核词页 词序 词页 词页摘要'
}
const esc=str=>str.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('|','\\|').replaceAll('`','&#96;').replaceAll('\n','<br>')
const code=s=>'`'+s.replaceAll('|','\\|')+'`'
const line=parts=>'| '+parts.join(' | ')+' |'
const tag='<!-- 由 工具/更新参考.cjs 从当前工具链生成。调整内容请改源码。 -->'
const documents=new Map()
function doc(name,lines){
    const txt=lines.join('\n').trimEnd()+'\n'
    assert.ok(!txt.includes('\r')&&!/(?: |\t)$/m.test(txt),name+' 含行尾空白')
    assert.ok(!documents.has(name))
    documents.set('docs/'+name,txt)
}
const terms=ask('目录')
assert.equal(terms.schema,'qimo/reference/1')
assert.deepEqual(terms.items.map(t=>t.summary),ask('内置'))
const items=new Map(terms.items.map(t=>[t.name,t]))
const names=Object.values(chapters).flatMap(s=>s.split(' '))
assert.equal(terms.items.length,items.size,'词目重名')
// 文法中的中文终结符包括上下文词。补充说明不应把这些词全部改成保留字。
const grammar=read('docs/契墨.ebnf').replace(/\(\*[\s\S]*?\*\)/g,'')
const literalWords=new Set([...grammar.matchAll(/"([\p{Script=Han}]+)"/gu)].map(m=>m[1]))
assert.ok(literalWords.size>=102,'文法词目提取不完整')
for(const word of literalWords)assert.ok(items.has(word),'文法词缺少参考 '+word)
assert.equal(names.length,new Set(names).size,'章节中的词目重复')
assert.deepEqual(names.slice().sort(),[...items.keys()].sort(),'章节分组与词目不符')
const src=read('内核/标准库.qm')
const lookups=part=>[...part.matchAll(/若 名 == “([^”]+)” \{ 返回 “(\d+);([^;]+);([^;]+);([^”]+)” \}/g)]
const k=src.indexOf('函数 工具签名（')
assert.ok(k>0)
const publicCalls=lookups(src.slice(0,k)),privateCalls=lookups(src.slice(k))
assert.ok(privateCalls.length>=16)
assert.equal(new Set([...publicCalls,...privateCalls].map(m=>m[1])).size,privateCalls.length+publicCalls.length)
for(const [,name] of privateCalls)assert.ok(!items.has(name),'工具专用入口外露 '+name)
for(const [,name,,effect,params,result] of publicCalls){
    const t=items.get(name)
    assert.ok(t,'缺少公开签名 '+name)
    assert.equal(t.effect,effect)
    assert.equal(t.signature,name+'（'+(params==='无'?'':params.replaceAll(',','，'))+'） → '+result)
}
assert.equal(terms.items.filter(t=>t.signature).length,publicCalls.length)
function termUsage(t){
    const {name,summary}=t
    assert.ok(summary && !summary.includes('`'),name)
    const parts=summary.split(/ {3,}/)
    let usage=parts.shift(),note=parts.join('　')
    if(!note && usage.includes('。')){
        const end=usage.indexOf('。')
        const heading=usage.slice(0,end)
        if(heading.includes('（')||heading.includes('→')){
            note=usage.slice(end+1)
            usage=heading
        }else{note=usage;usage=name}
    }
    return {usage,note}
}
function termRow(t){
    const {name,signature,effect}=t
    let {usage,note}=termUsage(t)
    if(signature && effect){
        const label=effect==='-'?'纯函数':effect==='操作'?'操作':'需要（'+effect+'）'
        if(!note.startsWith(label))note=label+(note?'。'+note:'')
    }
    return line([code(name),code(usage),note?esc(note):'—'])
}
const core=[
    '# 标准库与语法速查','',tag,'',
    '运行 '+code('qimo 说明 分摊')+' 可查单项。'+code('qimo 说明 目录 --json')+' 提供 '+items.size+' 个词目的名称与用法，其中 '+publicCalls.length+' 个调用同时给出前端的类型签名和效果字段。重载、泛型和语法结构以用法与[规范](规范.md)为准。','',
    '[English](reference.en.md) · [扩展接口](扩展.md) · [语言手册](语言手册.md) · [示例](../示例) · [权限](权限与日常库.md) · [诊断编号](诊断.md)','',
    '覆盖[正式文法](契墨.ebnf)中的 '+literalWords.size+' 个中文词。查询重名词时，用 '+code('qimo 说明 版本 --词目')+' 看铭牌的版本字段，用 '+code('qimo 帮助 版本')+' 查版本命令。两者都可加 '+code('--en')+'。','',
    '拿到 '+code('回执')+' 时先处理失败，再用成功值。想保留原文件可选 '+code('试建')+'，'+code('写入')+' 会替换已有文件。'+code('qimo 目标 项目')+' 分别列出主程序与测试需要的权限和可用目标。','',
    Object.keys(chapters).map(x=>'['+x+'](#'+x+')').join(' · '),''
]
for(const [title,list] of Object.entries(chapters)){
    core.push('## '+title,'','| 查词 | 用法 | 说明 |','|---|---|---|')
    for(const key of list.split(' '))core.push(termRow(items.get(key)))
    core.push('')
}
doc('标准库.md',core)
const zh=ask(),en=ask('--en')
const codes=rows=>rows.map(x=>x.code).sort()
assert.deepEqual(codes(zh),codes(en))
assert.equal(zh.length,new Set(codes(zh)).size)
const known=new Set(codes(zh))
for(const dir of ['内核','内核/本机']){
    for(const f of fs.readdirSync(resolve(dir))){
        if(!f.endsWith('.qm')||['基座.qm','网基.qm','码页数据.qm','字音表.qm'].includes(f))continue
        const source=read(dir+'/'+f)
        for(const [,id] of source.matchAll(/(?:\[|“|")(E\d{3})(?:\]|”|")/g))
            assert.ok(known.has(id),dir+'/'+f+' 中使用了未登记的诊断 '+id)
    }
}
for(const english of [false,true]){
    const rows=english?en:zh
    const lines=english?[
        '# Diagnostic reference','',tag,'',
        'Use '+code('qimo 说明 E301 --en')+' for one entry, or '+code('qimo 说明 --en --json')+' for all '+rows.length+' entries. The keywords in source code stay in Chinese. With '+code('检查 --en --json')+', the English message gives the category and remedy. '+code('originalMessage')+' retains the exact diagnostic in Chinese.','',
        'Check the exit status first. Source lines and columns start at 1. Zero means unknown. Paths and values can contain private data. Reproduce the issue with synthetic input before sharing a report.','',
        '[中文](诊断.md) · [Quick start](../README.en.md) · [Specification](spec.en.md) · [Library](reference.en.md) · [Commands](commands.en.md)','',
        '| Code | Meaning | What to try |','|---|---|---|'
    ]:[
        '# 诊断编号','',tag,'',
        '运行 '+code('qimo 说明 E301')+' 可查单项，'+code('qimo 说明 --json')+' 列出 '+rows.length+' 项。程序调用先看退出码，再读取对应命令的 JSON。','',
        '~~~powershell','.\\qimo.exe 版本 --json','.\\qimo.exe 检查 示例/小书房 --json','.\\qimo.exe 说明 E301','.\\qimo.exe 检查 示例/小书房 --en --json','~~~','',
        '行、列从 1 开始，0 表示未知。源文件中的列按 Unicode 码点计，LSP 文稿坐标按 UTF-16 计，从 0 开始。开启 '+code('--en')+' 后可以从 '+code('originalMessage')+' 取回具体的中文原因。诊断可能含路径和业务值，对外报告前请用虚构数据复现。','',
        '[English](诊断.en.md) · [命令参考](命令参考.md) · [可恢复与中止](规范.md) · [标准库](标准库.md)','',
        '| 编号 | 含义 | 排查办法 |','|---|---|---|'
    ]
    rows.sort((a,b)=>a.code<b.code?-1:a.code>b.code?1:0)
    for(const {code:id,title,remedy} of rows){
        assert.ok(/^E\d{3}$/.test(id)&&title&&remedy)
        lines.push(line([code(id),esc(title),esc(remedy)]))
    }
    doc(english?'诊断.en.md':'诊断.md',lines)
}
const index=JSON.parse(read('packages/index.json'))
let selfCast=read('docs/自铸.md')
for(const [label,name] of [['本机运行库','基座.qm'],['网页运行库','网基.qm']]){
    const hash=sha(fs.readFileSync(path.join(generated||resolve('内核'),name)))
    const row='| '+label+' | `'+hash+'` |'
    if(mode==='--write')selfCast=selfCast.replace(new RegExp('^\\| '+label+' \\| .+? \\|$','m'),row)
    assert.ok(selfCast.includes(row),'docs/自铸.md 未同步 '+name+' 摘要')
}
if(mode==='--write')fs.writeFileSync(resolve('docs/自铸.md'),selfCast)
const labTemplate=read('研习台/界面.html')
const lessons=JSON.parse(read('研习台/练习.json'))
assert.equal(new Set(lessons.map(x=>x.id)).size,lessons.length,'研习台练习标识重复')
for(const [name,label] of [['README.md','个练习'],['README.en.md','exercises'],['docs/独立编译.md','个练习']]){
    const text=read(name)
    const pattern=new RegExp('\\b(\\d+) '+label,'g')
    const next=text.replace(pattern,lessons.length+' '+label)
    assert.match(next,pattern,name+' 缺少练习数')
    if(mode==='--write' && text!==next)fs.writeFileSync(resolve(name),next)
    else assert.equal(next===text,true,name+' 练习数与研习台不符')
}
assert.match(labTemplate,/releases\/tag\/v1\.0\.0%2Bbuild\.20261228/,'研习台桌面版链接仍指向旧发布')
assert.doesNotMatch(labTemplate,/releases\/tag\/v1\.0\.0"/,'研习台桌面版链接仍指向可复用旧标签')
const sources=fs.readdirSync(resolve('扩展')).filter(f=>f.endsWith('.qm')).sort()
const extensions=[
    '# 扩展接口','',tag,'',
    '下列 '+sources.length+' 个包均为契墨源码。接口从 '+code('qimo 接口快照')+' 提取，保留契约、单位、可变参数与公开类型。每份源码的末尾都有可运行的测试。','',
    '[English](extensions.en.md) · [签名包目录](../packages) · [从导入到逐笔核账](逐笔核账.md) · [标准库](标准库.md)','',
    sources.map(f=>'['+f.slice(0,-3)+'](#'+f.slice(0,-3).toLowerCase()+')').join(' · '),''
]
const packages=[]
let count=0
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-ref-'))
try{
    for(const [n,f] of sources.entries()){
        const name=f.slice(0,-3)
        const rel='扩展/'+f
        const digest=sha(fs.readFileSync(resolve(rel)))
        const pkg=index.Packages.find(p=>p.Name===name&&p.SourceSHA===digest)
        assert.ok(pkg,'当前源码与登记摘要不符 '+name)
        const out=path.join(temp,n+'.json')
        exec('接口快照',rel,out)
        const obj=JSON.parse(fs.readFileSync(out,'utf8'))
        assert.equal(obj.Format,2)
        const signatures=Object.values(obj.Exports)
        assert.ok(signatures.length)
        const head=read(rel).match(/^(?:#.*\n)+/)
        const desc=head?head[0].trim().split('\n').map(s=>s.replace(/^#\s*/,'' )).join(''):''
        extensions.push('## '+name,'','['+name+'@'+pkg.Version+'](../'+rel+') · '+signatures.length+' 项公开声明','')
        if(desc)extensions.push(desc,'')
        for(const sig of signatures)assert.ok(!sig.includes('~~~'))
        extensions.push('~~~qm',...signatures,'~~~','')
        packages.push({name,rel,version:pkg.Version,signatures})
        count+=signatures.length
    }
}finally{fs.rmSync(temp,{recursive:true,force:true})}
doc('扩展.md',extensions)
const nativeCommands=JSON.parse(exec('帮助','--json'))
const travelCommands=JSON.parse(exec('帮助','--随行','--json'))
const travel=new Map(travelCommands.map(item=>[item.name,item]))
for(const list of [nativeCommands,travelCommands]){
    assert.equal(new Set(list.map(r=>r.name)).size,list.length)
    for(const r of list)assert.ok(r.name&&r.description&&r.category&&r.usage.startsWith('qimo '+r.name))
}
assert.ok(travelCommands.every(({name})=>nativeCommands.some(item=>item.name===name)))
const sections=[...new Set(nativeCommands.map(item=>item.category))]
const manual=[
    '# 命令参考','',tag,'',
    'Windows 原生版提供 '+nativeCommands.length+' 个命令。Windows x64、Linux x64、Linux ARM64 与 macOS ARM64 随行版各提供 '+travel.size+' 个命令。'+code('qimo 帮助 --json')+' 返回当前工具的清单，'+code('qimo 帮助 变更')+' 单查一项。Windows 原生版还可用 '+code('qimo 帮助 --随行 --json')+' 查看另一份清单。独立终端编译器 '+code('qimoc')+' 从标准输入读取源码，详见[独立编译](独立编译.md)。','',
    '下表第一列给出原生版的用法。随行版参数有区别时在下方另列。项目可以是入口 '+code('.qm')+' 文件或含 '+code('契墨.json')+' 的目录。方括号表示可选，竖线表示任选一项，省略号表示可以重复。标为「新」的目标须使用尚不存在的路径。','',
    '~~~powershell','.\\qimo.exe 检查 示例/小书房 --json','.\\qimo.exe 试判 示例/小书房 借期 教师 普通书','.\\qimo.exe 变更 示例/小书房/原案.qm 示例/小书房 借期 --限改 示例/小书房/只改教师.qmc','.\\qimo.exe 沙箱 示例/寄单 --带入 示例/寄单/订单.csv --取回 明细.csv 新明细.csv -- 订单.csv 明细.csv','~~~','',
    '静态命令如 '+code('检查')+'、'+code('目标')+'、'+code('判表')+' 和 '+code('变更')+' 不运行项目。执行入口、测试、调试及重放会运行代码。Windows 原生版的 '+code('运行 --受信 项目')+' 与 '+code('测试 --受信 项目')+' 允许直接使用本机权限。'+code('运行 项目 --受信')+' 会把该词当成应用参数。直接打开已生成的程序也按当前用户权限执行。','',
    '[English](commands.en.md) · [语言手册](语言手册.md) · [编辑器与调试](自主前端.md) · [隔离文件](隔离文件.md) · [包仓库](../packages) · [核对交付](原生与工程.md)','',
    sections.map(name=>'['+name+'](#'+name.replace(/[，、]/g,'')+')').join(' · '),''
]
for(const group of sections){
    manual.push('## '+group,'','| Windows 原生版命令 | 随行版 | 用途 |','|---|---|---|')
    const local=nativeCommands.filter(item=>item.category===group)
    const overrides=[]
    for(const item of local){
        const alt=travel.get(item.name)
        const changed=alt&&(alt.usage!==item.usage||alt.description!==item.description)
        manual.push(line([code(item.usage),changed?'见下表':alt?'相同':'—',esc(item.description)]))
        if(changed)overrides.push(line([code(alt.usage),esc(alt.description)]))
    }
    if(overrides.length)manual.push('','| 随行版命令 | 差异 |','|---|---|',...overrides)
    manual.push('')
}
doc('命令参考.md',manual)
require('./英文参考/生成.cjs')({read,code,esc,line,doc,sha,chapters,items,termUsage,
                              publicCalls,packages,nativeCommands,travel,sections,exec,ask,literalWords})

const conflicts=[]
for(const [file,body] of documents){
    const filename=resolve(file)
    if(fs.existsSync(filename)){
        assert.ok(fs.lstatSync(filename).isFile(),filename)
        if(read(file)===body)continue
    }
    if(mode==='--check')conflicts.push(file)
    else fs.writeFileSync(filename,body,{encoding:'utf8'})
}
if(conflicts.length)throw Error('以下文档与当前工具链不符，请以 --write 更新并检查差异 '+conflicts.join('、'))
console.log('通过  双语文档  原生/随行命令 '+nativeCommands.length+'/'+travelCommands.length+'，词目 '+items.size+'，公开标准签名 '+publicCalls.length+'，双语诊断 '+zh.length+'，扩展 '+sources.length+' 包 '+count+' 项声明')
