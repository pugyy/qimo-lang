'use strict'
// Run only against a newly generated test workspace via 工具/编辑器验收.cjs.
const vscode = require('vscode')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const wait = n=>new Promise(r=>setTimeout(r,n))
async function until(fn,label,timeout=15000) {
    const start=Date.now()
    while(Date.now()-start<timeout) {
        const value=await fn()
        if (value) return value
        await wait(150)
    }
    throw new Error('等待超时 '+label)
}
async function run(){
    const home=process.env.QIMO_VSCODE_TEST
    assert.ok(home&&path.isAbsolute(home))
    const english=process.env.QIMO_VSCODE_EN==='1'
    const dir=path.join(home,'demo')
    assert.equal(path.relative(fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath),fs.realpathSync(dir)),'')
    assert.ok(vscode.workspace.isTrusted)
    const record = text=>fs.appendFileSync(path.join(home,'result.log'),text+'\n')
    const file = name=>vscode.Uri.file(path.join(dir,name))
    const cmd=(...args)=>vscode.commands.executeCommand(...args)
    try {
        const uri=file('借期.qm')
        const doc=await vscode.workspace.openTextDocument(uri)
        await vscode.window.showTextDocument(doc)
        assert.equal(doc.languageId,'qimo')
        const extension=vscode.extensions.getExtension('pugyy.qimo')
        assert.ok(extension)
        await extension.activate()
        record('activate')
        const list=await until(async()=>{
            const items=await cmd('vscode.executeDocumentSymbolProvider',uri)
            if(items?.some(i=>i.name==='借期'))return items
        },'大纲')
        record('outline '+list.map(i=>i.name).join(' '))
        const position = new vscode.Position(4,3)
        const hover=await cmd('vscode.executeHoverProvider',uri,position)
        assert.match(hover.flatMap(h=>h.contents).map(md=>md.value??md).join(' '),/借期/)
        const builtIn=await cmd('vscode.executeHoverProvider',uri,new vscode.Position(10,1))
        assert.match(builtIn.flatMap(h=>h.contents).map(md=>md.value??md).join(' ').replaceAll('&nbsp;', ' '),english?/Print a line to standard output/:/写一行/)
        record((english?'English':'Chinese')+' built-in hover')
        const lenses=await cmd('vscode.executeCodeLensProvider',uri)
        assert.ok(lenses.some(l=>l.command?.command==='qimo.compare'))
        const found=await cmd('vscode.executeWorkspaceSymbolProvider','借期')
        assert.ok(found.some(x=>x.name==='借期'))
        const use=await cmd('vscode.executeReferenceProvider',uri,position)
        assert.ok(use.length>=3,JSON.stringify(use))
        const rename=await cmd('vscode.executeDocumentRenameProvider',uri,position,'还书期限')
        assert.ok(rename.get(uri)?.length>=3)
        record('hover codelens workspace references rename')
        assert.match(await cmd('qimo.review',uri),/源码契单/)
        assert.match(await cmd('qimo.targets',uri),/WASI/)
        assert.match(await cmd('qimo.check',uri),english?/Check passed/:/通过/)
        assert.match(await cmd('qimo.test',uri),/通过/)
        record('review targets check test')
        const end=doc.lineAt(doc.lineCount-1).range.end
        const changes=new vscode.WorkspaceEdit()
        changes.insert(uri,end,'\n输出（“🙂”，未知量）\n')
        await vscode.workspace.applyEdit(changes)
        const diagnostic=await until(()=>vscode.languages.getDiagnostics(uri).find(d=>d.code==='E107'),'实时诊断')
        if(english) assert.match(diagnostic.message,/Type, binding or argument mismatch|Compare the declared types/)
        assert.equal(diagnostic.range.start.character,'输出（“🙂”，'.length)
        const repair=new vscode.WorkspaceEdit()
        repair.delete(uri,new vscode.Range(end,doc.lineAt(doc.lineCount-1).range.end))
        await vscode.workspace.applyEdit(repair)
        await until(()=>vscode.languages.getDiagnostics(uri).length===0,'消除诊断')
        record('utf16 invalid repaired')
        // The dependency stays closed. Only a filesystem notification can refresh the importer.
        const importer=file('盘点.qm'), lib=file('计数.qm')
        const consumer=await vscode.workspace.openTextDocument(importer)
        await vscode.window.showTextDocument(consumer)
        await until(async()=> (await cmd('vscode.executeDocumentSymbolProvider',importer))?.some(x=>x.name==='盘点'),'依赖初始解析')
        const original=fs.readFileSync(lib.fsPath,'utf8')
        const version=consumer.version
        assert.equal(vscode.languages.getDiagnostics(importer).length,0)
        fs.writeFileSync(lib.fsPath,original.replace('数量','件数'))
        await until(()=>vscode.languages.getDiagnostics(importer).some(d=>d.code==='E501'),'外部修改依赖')
        fs.writeFileSync(lib.fsPath,original)
        await until(()=>vscode.languages.getDiagnostics(importer).length===0,'外部恢复依赖')
        assert.equal(consumer.version,version)
        record('dependency watcher E501 repaired')
        // Only the binary asset changes. Leave the entry open and never open the icon as text.
        const plate=file('铭牌 𠮷/入口.qm'), icon=file('铭牌 𠮷/图片/印章.ICO')
        const bytes=fs.readFileSync(path.resolve(__dirname,'../../内核/契墨印.ico'))
        fs.mkdirSync(path.dirname(icon.fsPath),{recursive:true})
        fs.writeFileSync(icon.fsPath,bytes,{flag:'wx'})
        fs.writeFileSync(plate.fsPath,'铭牌 “书房” 版本 “1.0.0” 图标 “图片/印章.ICO”\n函数 余量（） → 整数 { 返回 7 }\n',{flag:'wx'})
        const entry=await vscode.workspace.openTextDocument(plate)
        await vscode.window.showTextDocument(entry)
        await until(async()=> (await cmd('vscode.executeDocumentSymbolProvider',plate))?.some(x=>x.name==='余量'),'铭牌初始解析')
        const originalVersion=entry.version
        assert.equal(vscode.languages.getDiagnostics(plate).length,0)
        fs.writeFileSync(icon.fsPath,Buffer.alloc(40))
        await until(()=>vscode.languages.getDiagnostics(plate).some(d=>d.code==='E402'),'外部损坏图标')
        fs.writeFileSync(icon.fsPath,bytes)
        await until(()=>vscode.languages.getDiagnostics(plate).length===0,'外部恢复图标')
        assert.equal(entry.version,originalVersion)
        record('icon watcher E402 repaired')
        if (process.env.QIMO_VSCODE_DEBUG==='1') {
            if (doc.isDirty) assert.ok(await doc.save())
            const schema=extension.packageJSON.contributes.debuggers.find(d=>d.type==='qimo').configurationAttributes.launch.properties
            assert.equal(schema.stopOnEntry.type,'boolean')
            assert.equal(schema.stdin.type,'string')
            const target=file('断点.qm')
            const bp=new vscode.SourceBreakpoint(new vscode.Location(target,new vscode.Position(1,4)),true,'数 == 7','1')
            const next=new vscode.SourceBreakpoint(new vscode.Location(target,new vscode.Position(6,0)))
            vscode.debug.addBreakpoints([bp])
            let stops=0, finished=false, added=false
            const trace=vscode.debug.registerDebugAdapterTrackerFactory('qimo',{createDebugAdapterTracker:()=>({
                onDidSendMessage(m) {
                    if(m.event==='stopped')stops++
                    if(m.event==='terminated')finished=true
                    if(m.command==='setBreakpoints'&&m.body?.breakpoints?.some(b=>b.line===7&&b.verified))added=true
                    if(m.type==='response'&&!m.success)record('adapter '+JSON.stringify(m))
                }
            })})
            try {
                const ok=await vscode.debug.startDebugging(vscode.workspace.workspaceFolders[0],{type:'qimo',request:'launch',name:'契墨隔离调试',program:target.fsPath,args:[],stopOnEntry:false,stdin:'调试> \n'})
                assert.ok(ok)
                await until(()=>stops===1,'条件断点')
                const session=vscode.debug.activeDebugSession
                const stack=await session.customRequest('stackTrace',{threadId:1})
                assert.equal(stack.stackFrames[0].line,2)
                const scopes=await session.customRequest('scopes',{frameId:stack.stackFrames[0].id})
                const vars=await session.customRequest('variables',{variablesReference:scopes.scopes[0].variablesReference})
                assert.ok(vars.variables.some(v=>v.name==='数'&&v.value==='7'),JSON.stringify(vars))
                const evaluate=(expression,index=0)=>session.customRequest('evaluate',{expression,context:'watch',frameId:stack.stackFrames[index].id})
                assert.equal((await evaluate('数 * 2')).result,'14')
                assert.equal(JSON.parse((await evaluate('输入',1)).result),'调试> ')
                const list=await evaluate('各',1)
                assert.equal(list.indexedVariables,2)
                const items=await session.customRequest('variables',{variablesReference:list.variablesReference,start:1,count:1})
                assert.equal(items.variables[0].value,'8')
                vscode.debug.addBreakpoints([next])
                await until(()=>added,'动态添加断点')
                await session.customRequest('continue',{threadId:1})
                await until(()=>stops===2,'命中新断点')
                assert.equal((await session.customRequest('stackTrace',{threadId:1})).stackFrames[0].line,7)
                await session.customRequest('continue',{threadId:1})
                await until(()=>finished,'完成')
                record('debug-break stack variables continue condition evaluate paging stdin dynamic')
            } finally {
                trace.dispose()
                vscode.debug.removeBreakpoints([bp,next])
            }
        }
        record('PASS')
    } catch(e){record(e.stack||String(e));throw e}
}
module.exports={run}
