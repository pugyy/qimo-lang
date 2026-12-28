'use strict'
// 不从正在验收的编译器更新基线。刻印编码有意改变时，先复核三个文件格式和调用结果。
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const {spawnSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const assert=require('node:assert/strict')
const {loadTable}=require('../示例/跨语言嵌入/match.cjs')
const root=path.resolve(__dirname,'..')
const sha=data=>createHash('sha256').update(data).digest('hex')
const read=file=>fs.readFileSync(path.join(root,file),'utf8')
const expected={
    借期:{
        wasm:'29744c326d4331756fc2f411fb97b15ee2ee6374cbb4e64c4a92a8dc6ee2c06f',
        dll:'89e0ec8436ec2057e1287d3e60112a4c89e0a4060d39603abe4c740dc6357f1d',
        exe:'d1445472ba3bafb355554194afd89726d04b813a32bb58b359e5d5c834ae1028'
    },
    寄费:{
        wasm:'ee76a23dbb9ea06df0994800428295b6e4425dd022b759c360c12301bac8d5f2',
        dll:'aa2456adf1916bbd07354a1f562ab594d8e65d638686f03c16256546fd2ec44d',
        exe:'34a5afa1661bd85e2c6de3fa7fdcc916376bc72df7a53709e1fecd8a3f4cc0f3'
    }
}
const kinds=['wasm','dll','exe']
const loan='docs/借期.qm', terms='docs/借期.qmc', project='示例/小书房', price='示例/精确计费.qm'
const partial='约定 借期（教师，普通书） == 60天\n'
const queries={
    借期:[
        [['学生','工具书'],{row:1,value:'7天',reason:'工具书限借一周'}],
        [['学生','普通书'],{row:2,value:'30天',reason:'学生借阅'}],
        [['教师','普通书'],{row:3,value:'60天',reason:'教学备课'}]
    ],
    寄费:[
        [['邮寄','49.98'],{row:2,value:'4.50元',reason:'未满 49.99 元，收取寄费'}],
        [['邮寄','49.99'],{row:3,value:'0.00元',reason:'书款满 49.99 元免邮'}]
    ]
}
function verify(name,kind,bytes) {
    assert.equal(sha(bytes),expected[name][kind],name+'.'+kind+' 的字节发生变化')
    if(kind==='wasm') {
        const {meta,decide}=loadTable(bytes)
        assert.equal(meta.name,name)
        for(const [cells,decision] of queries[name]) assert.deepEqual(decide(...cells),decision)
    }
}
function checkStream(execute) {
    const args=(name,kind)=>['刻印',name,'--目标',kind]
    const envelope=(新,约)=>JSON.stringify({新,约})
    const entry='借期.qm'
    const json=JSON.stringify({main:entry,files:{[entry]:read(project+'/'+entry)},locks:{}})
    for(const kind of kinds) {
        const strict=[...args('借期',kind),'--严约']
        verify('借期',kind,execute(strict,envelope(read(loan),read(terms))))
        verify('借期',kind,execute([...strict,'--工程'],envelope(json,read(terms))))
        verify('寄费',kind,execute(args('寄费',kind),read(price)))
    }
    const strict=[...args('借期','wasm'),'--严约']
    execute(strict,envelope(read(loan),partial),/E307/)
    execute(strict,envelope(read(project+'/原案.qm'),read(terms)),/E306/)
    execute(strict,'{}',/E402/)
    execute(['刻印'],read(loan),/E001/)
    execute(args('借期','so'),read(loan),/E501/)
    execute(args('不存在','wasm'),read(loan),/E306/)
    console.log('通过  标准流刻印九次，六种拒绝均未产生二进制')
}
function verifyTool(tool,report) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-imprint-'))
    const file=n=>path.join(dir,n)
    function call(exe,args,code) {
        const p=spawnSync(exe,args,{cwd:root,timeout:90000,windowsHide:true,encoding:'utf8'})
        if(p.error) throw p.error
        const msg=args.join(' ')+'\n'+(p.stderr+p.stdout).slice(0,540)
        assert.equal(p.signal,null,msg)
        if(code) {
            assert.ok(p.status>0 && (p.stderr+p.stdout).includes('['+code+']'),msg)
        } else {
            assert.equal(p.status,0,msg)
            assert.equal(p.stderr,'',msg)
        }
        return p.stdout.replaceAll('\r\n','\n')
    }
    try {
        const clauses=file('部分约定.qmc')
        fs.writeFileSync(clauses,partial)
        const digests={}
        for(const [name,src,spec] of [['借期',loan,terms],['借期',project,project+'/借期.qmc'],['寄费',price]]) {
            digests[name]??={}
            for(const kind of kinds) {
                const output=file(name+(src===project?' 工程版':' 单文件')+'.'+kind)
                const args=['刻印',src,name,output,...(spec?['--严约',spec]:[])]
                assert.match(call(tool,args),/刻印完成/)
                const data=fs.readFileSync(output)
                verify(name,kind,data)
                digests[name][kind]=sha(data)
                if(process.platform==='win32' && process.arch==='x64' && kind==='exe') {
                    for(const [cells,decision] of queries[name]) {
                        const args=name==='寄费'?[cells[0],cells[1]+'元']:cells
                        assert.equal(call(output,args),decision.value+'  ·  '+decision.reason+'\n')
                    }
                }
                if(src===loan) {
                    call(tool,args,'E002')
                    assert.ok(data.equals(fs.readFileSync(output)))
                }
            }
        }
        function deny(src,name,kind,opts,code) {
            const dest=file('拒绝.'+kind)
            call(tool,['刻印',src,name,dest,...opts],code)
            assert.ok(!fs.existsSync(dest))
        }
        deny(loan,'借期','wasm',['--严约',clauses],'E307')
        deny(project+'/原案.qm','借期','dll',['--严约',terms],'E306')
        deny(loan,'不存在','exe',[],'E306')
        deny(loan,'借期','so',[],'E501')
        deny(loan,'借期','wasm',['--严约'],'E001')
        assert.deepEqual(digests,expected)
        const result={schema:'qimo/imprint/1',tool:sha(fs.readFileSync(tool)),builds:9,rejections:8,digests}
        if(report)fs.writeFileSync(report,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
        console.log('通过  两张表、单文件和工程、三种刻印目标共九次构建，八项拒绝')
    } finally {
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})
    }
}
module.exports={checkStream,expected}
if(require.main===module) verifyTool(path.resolve(process.argv[2] || 'qimo.exe'),process.argv[3])
