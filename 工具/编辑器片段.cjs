'use strict'
// Hermetic sample compilation for all published editor snippets. Dropping a
// second reference to a snippet field must not yield an unbound identifier.
const fs=require('node:fs'), path=require('node:path')
const assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..','编辑器','VSCode')
const tool=path.resolve(process.argv[2])
const {findTool,invoke,inspect}=require(path.join(root,'bridge.cjs'))
function fill(lines) {
    const seen=new Map()
    return lines.join('\n').replace(/\$\{(\d+):([^}]+)\}|\$(\d+)/g,(_,n,text,ref)=>{
        if(n)seen.set(n,text)
        assert.ok(seen.has(n||ref))
        return seen.get(n||ref)
    })+'\n'
}
async function main(){
    assert.throws(()=>findTool('./qimo'),/绝对路径/)
    assert.throws(()=>findTool('','.'),/绝对路径/)
    const exe=findTool(tool)
    const version=await inspect(exe)
    assert.equal(version.version,'1.0.0')
    const tables=JSON.parse(await invoke(exe,['判表',path.resolve('docs/借期.qm')]))
    assert.equal(tables[0].名,'借期')
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qimo-editor-'))
    try{
        const snippets=JSON.parse(fs.readFileSync(path.join(root,'snippets.json'),'utf8'))
        for (const [name,info] of Object.entries(snippets)) {
            const file=path.join(dir,name+' & ! %.qm')
            fs.writeFileSync(file,fill(info.body),{flag:'wx'})
            assert.match(await invoke(exe,['检查',file]),/通过/)
        }
        console.log('通过  VS Code 编译器定位、判表、特殊路径与默认补全片段 '+Object.keys(snippets).length)
    } finally {fs.rmSync(dir,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})
