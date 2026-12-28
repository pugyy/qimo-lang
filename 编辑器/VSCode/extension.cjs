'use strict'
const vscode = require('vscode')
const {LanguageClient, RevealOutputChannelOn} = require('vscode-languageclient/node')
const path = require('node:path')
const {findTool,inspect,invoke} = require('./bridge.cjs')
const {workspace,window,commands,debug,Uri} = vscode

const conf = () => workspace.getConfiguration('qimo')
const selector = {scheme:'file',language:'qimo'}
const english = () => !!conf().get('englishDiagnostics')
let client, output, log, compiler, watcher
let transition = Promise.resolve()

async function chooseTool() {
    const selected = await window.showOpenDialog({
        title:'选择契墨编译器', canSelectMany:false, canSelectFolders:false,
        openLabel:'选择 qimo', filters:process.platform==='win32'?{契墨:['exe']}:undefined
    })
    if (!selected?.length || selected[0].scheme!=='file') return
    const exe = findTool(selected[0].fsPath)
    const choice = await window.showWarningMessage('使用此程序提供语言服务和工程检查？',{modal:true,detail:exe},'使用此编译器')
    if (choice !== '使用此编译器') return
    await inspect(exe)
    await conf().update('executable',exe,vscode.ConfigurationTarget.Global)
}
async function stop() {
    const old = client
    compiler = client = undefined
    watcher?.dispose()
    watcher = undefined
    if (old) await old.dispose()
}
async function restart() {
    await stop()
    if (!workspace.isTrusted) return
    const exe = findTool(conf().get('executable',''))
    const version = await inspect(exe)
    watcher = workspace.createFileSystemWatcher('**/{*.qm,*.[iI][cC][oO],契墨.json,契墨.lock,依赖.lock}')
    const service = new LanguageClient('qimo','契墨',{
        command:exe,args:english()?['语言服务','--en']:['语言服务'],
        options:{cwd:path.dirname(exe),windowsHide:true,shell:false}
    },{
        documentSelector:[selector],outputChannel:log,
        synchronize:{fileEvents:watcher},
        revealOutputChannelOn:RevealOutputChannelOn.Never
    })
    client=service
    try {await service.start()}
    catch (e) {await stop().catch(()=>{}); throw e}
    compiler={exe,version}
    log.info('契墨 '+version.version+' · '+version.build+' · '+version.target)
    return version
}
function queueRestart() {
    transition = transition.catch(()=>{}).then(restart)
    return transition
}
function activeTool() {
    if (!workspace.isTrusted || !compiler) throw new Error('请在受信任的本机工作区选择契墨编译器。')
    return compiler
}
function currentFile(uri) {
    const source = uri instanceof Uri ? uri : window.activeTextEditor?.document.uri
    if (!source || source.scheme!=='file' || !source.fsPath.endsWith('.qm')) throw new Error('请先打开本机的 .qm 文件。')
    const dirty = workspace.textDocuments.find(d=>d.isDirty && d.uri.scheme==='file' && /\.(qm|qmc)$/u.test(d.fileName))
    if (dirty) throw new Error('命令使用已保存的工程，请先保存 '+path.basename(dirty.fileName)+'。编辑提示仍会读取未保存的改动。')
    return source.fsPath
}
async function report(args) {
    const {exe}=activeTool()
    const task = new AbortController()
    const result = await window.withProgress({location:vscode.ProgressLocation.Window,title:'契墨 · '+args[0],cancellable:true},async (_,token)=>{
        const sub=token.onCancellationRequested(()=>task.abort())
        try {return await invoke(exe,args,task.signal)}
        finally {sub.dispose()}
    })
    output.clear()
    output.appendLine(result)
    output.show(true)
    return result
}
async function pickTable(file,proposed) {
    const text=await invoke(activeTool().exe,['判表',file])
    const tables=JSON.parse(text)
    if (!tables.length) throw new Error('当前工程没有规则或判表。')
    if (proposed) {
        const table=tables.find(t=>t.名===proposed)
        if (!table) throw new Error('声明已变化，请重新选择。')
        return table
    }
    if (tables.length===1) return tables[0]
    const items=tables.map(table=>({label:table.名,description:table.参数.join('，'),table}))
    return (await window.showQuickPick(items,{title:'选择规则或判表'}))?.table
}
async function analyze(uri,proposed) {
    const file=currentFile(uri)
    const table = await pickTable(file,proposed)
    if (!table) return
    const action=await window.showQuickPick([
        {label:'反推',description:'哪些输入会得到这个结果？'},
        {label:'试判',description:'给出输入，查看结果、依据和出处'},
        {label:'求变',description:'要得到指定结果，当前输入怎样改？'},
        {label:'趋势',description:'找出结果变化方向和边界'},
        {label:'生成测试',description:'列出可复用的边界断言'}
    ],{title:table.名+'（'+table.参数.join('，')+'）'})
    if (!action) return
    const args=[action.label,file,table.名]
    if (['反推','求变'].includes(action.label)) {
        const which=await window.showQuickPick(table.可得.map(value=>({label:value||'空文本',value})),{title:'选择期望结果'})
        if (!which) return
        args.push(which.value)
    }
    if (['求变','试判'].includes(action.label)) {
        for (const name of table.参数) {
            const value=await window.showInputBox({title:table.名+' · '+name,prompt:'输入契墨值，保留单位，如 50元'})
            if (value===undefined) return
            args.push(value)
        }
    }
    return report(args)
}
async function compare(uri,proposed) {
    const file=currentFile(uri)
    const table=await pickTable(file,proposed)
    if (!table) return
    const [old]=await window.showOpenDialog({title:'选择原方案（当前文件是新方案）',defaultUri:Uri.file(path.dirname(file)),canSelectMany:false,filters:{契墨:['qm']}})||[]
    if (!old||old.scheme!=='file') return
    const mode=await window.showQuickPick([
        {label:'列出全部变化',args:[]},
        {label:'按人工约定检查允许的变化',args:['--限改']},
        {label:'生成可复测的变化样本',args:['--样本']}
    ],{title:table.名+' · '+path.basename(old.fsPath)+' → '+path.basename(file)})
    if (!mode) return
    if (mode.args[0]==='--限改') {
        const [rule]=await window.showOpenDialog({title:'选择允许变更的约定文件',defaultUri:Uri.file(path.dirname(file)),filters:{契墨约定:['qmc']}})||[]
        if (!rule||rule.scheme!=='file') return
        mode.args.push(rule.fsPath)
    }
    return report(['变更',old.fsPath,file,table.名,...mode.args])
}
function register(context,name,fn) {
    context.subscriptions.push(commands.registerCommand('qimo.'+name,async (...args)=>{
        try {return await fn(...args)}
        catch(e) {
            if (e.name==='AbortError') return
            output.clear()
            output.appendLine(e.message)
            output.show(true)
            void window.showErrorMessage('契墨 · '+e.message.split('\n')[0].slice(0,160))
        }
    }))
}
function registerDebugger(context) {
    context.subscriptions.push(debug.registerDebugConfigurationProvider('qimo',{
        resolveDebugConfiguration(_folder,config) {
            if (!config.type && window.activeTextEditor?.document.languageId==='qimo') {
                return {type:'qimo',request:'launch',name:'契墨 · 调试当前文件',program:currentFile()}
            }
            return config
        },
        resolveDebugConfigurationWithSubstitutedVariables(_folder,config) {
            if (activeTool().version.schema!=='qimo/version/1'||process.platform!=='win32') throw new Error('调试需要 Windows 原生版。')
            if (!path.isAbsolute(config.program||'')||config.request!=='launch'||config.debugServer!=null) throw new Error('只支持本机启动。请指定 .qm 文件的绝对路径。')
            if (config.stopOnEntry!==undefined && typeof config.stopOnEntry!=='boolean') throw new Error('stopOnEntry 需要布尔值。')
            if (config.stdin!==undefined && (typeof config.stdin!=='string'||Buffer.byteLength(config.stdin)>1048576)) throw new Error('stdin 需要不超过 1 MiB 的 UTF-8 文本。')
            currentFile(Uri.file(config.program))
            return config
        }
    }))
    context.subscriptions.push(debug.registerDebugAdapterDescriptorFactory('qimo',{
        createDebugAdapterDescriptor() {
            const {exe}=activeTool()
            return new vscode.DebugAdapterExecutable(exe,['调试协议'],{cwd:path.dirname(exe)})
        }
    }))
}
async function activate(context) {
    log=window.createOutputChannel('契墨 · 语言服务',{log:true})
    output=window.createOutputChannel('契墨 · 检查与审阅')
    context.subscriptions.push(log,output)
    register(context,'selectTool',chooseTool)
    register(context,'restart',queueRestart)
    register(context,'rules',analyze)
    register(context,'compare',compare)
    for (const [name,cmd] of Object.entries({check:'检查',review:'契单',targets:'目标',test:'测试'})) {
        register(context,name,uri=>report([cmd,currentFile(uri),...(cmd==='检查'&&english()?['--en']:[])]))
    }
    registerDebugger(context)
    context.subscriptions.push(vscode.languages.registerCodeLensProvider(selector,{
        async provideCodeLenses(doc,token) {
            if (!compiler||doc.isDirty) return []
            const symbols = await commands.executeCommand('vscode.executeDocumentSymbolProvider',doc.uri)
            if (!symbols||token.isCancellationRequested) return []
            return symbols.flatMap(s=>{
                const range = s.selectionRange || s.range || s.location?.range
                if (!range || !/^\s*(规则|判表)\s+/u.test(doc.lineAt(range.start.line).text)) return []
                return ['分析规则','比较旧稿'].map((title,i)=>new vscode.CodeLens(range,{
                    title,command:i?'qimo.compare':'qimo.rules',arguments:[doc.uri,s.name]
                }))
            })
        }
    }))
    const connect = async ()=>{
        try {return await queueRestart()}
        catch(e) {
            log.error(e.message)
            void window.showWarningMessage('契墨 · '+e.message.split('\n')[0],'选择编译器')
                .then(action=>{if (action) void commands.executeCommand('qimo.selectTool')})
        }
    }
    context.subscriptions.push(workspace.onDidChangeConfiguration(e=>{
        if(e.affectsConfiguration('qimo.executable')||e.affectsConfiguration('qimo.englishDiagnostics')) void connect()
    }))
    if (workspace.isTrusted) await connect()
}
async function deactivate() {await transition.catch(()=>{}); await stop()}
module.exports={activate,deactivate}
