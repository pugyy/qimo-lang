// 只加载本轮开发器在独立临时目录生成的 DLL 和 Wasm。Java、Go 通过参数显式启用。
'use strict'
const {spawnSync} = require('node:child_process')
const {parseArgs} = require('node:util')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {loadTable} = require('../示例/跨语言嵌入/match.cjs')
const {values,positionals} = parseArgs({allowPositionals:true,options:{
    python:{type:'string',default:'python'}, go:{type:'string'},
    java:{type:'string'}, gson:{type:'string'}
}})
assert.ok(positionals.length <= 1,'只接受一份 Windows 开发器')
assert.equal(!!values.java,!!values.gson,'Java 验收同时指定 --java 和 --gson')
const tool = path.resolve(positionals[0] || 'qimo.exe')
const sample = f => path.join(__dirname,'..','示例','跨语言嵌入',f)
const root = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-embed-'))
const tables = path.join(root,'跨语言 📚')
const file = name => path.join(tables,name)
const hosts = [
    ['Node.js',process.execPath,[sample('match.cjs')],'wasm'],
    ['Python',values.python,['-B',sample('match.py')],'dll']
]
function run(exe,args,{input,fail,cwd}={}) {
    const r = spawnSync(exe,args,{cwd,windowsHide:true,encoding:'utf8',input,timeout:120000})
    if (r.error) throw r.error
    const log = path.basename(exe) + ' ' + args.join(' ') + '\n' + (r.stdout+r.stderr).slice(0,1300)
    assert.equal(r.signal,null,log)
    if (fail) {
        assert.equal(r.status,1,log)
        assert.equal(r.stdout,'',log)
        assert.match(r.stderr,fail,log)
    } else assert.equal(r.status,0,log)
    return r.stdout
}
function prepare() {
    if (values.go) {
        const exe = file('Go 调用.exe')
        run(values.go,['build','-trimpath','-buildvcs=false','-o',exe,sample('match_windows_amd64.go')])
        hosts.push(['Go',exe,[],'dll'])
    }
    if (values.java) {
        const jar = path.resolve(values.gson)
        const javac = path.join(path.dirname(values.java),'javac.exe')
        // 非中文 Windows 上 javac 启动器可能把命令行中的中文转为问号。使用相对文件名，
        // 仍以 UTF-8 传递带中文的真实 DLL 路径，在同一份刻印文件上验收。
        fs.copyFileSync(jar,path.join(root,'gson.jar'),fs.constants.COPYFILE_EXCL)
        fs.copyFileSync(sample('Match.java'),path.join(root,'Match.java'),fs.constants.COPYFILE_EXCL)
        run(javac,['-encoding','UTF-8','-proc:none','-cp','gson.jar','-d','.','Match.java'],{cwd:root})
        hosts.push(['Java',values.java,['--enable-native-access=ALL-UNNAMED','-cp','.'+path.delimiter+'gson.jar','Match'],'dll'])
    }
}
function invoke([name,exe,flags,ext],rule,args,fail) {
    const pathName = file(rule+'.'+ext)
    if (name==='Java') return run(exe,[...flags,'--dll-stdin',...args.map(String)],{fail,cwd:root,input:pathName+'\n'})
    return run(exe,[...flags,pathName,...args.map(String)],{fail})
}
// 同一行由规则源文本的批量判定和每个独立宿主各算一次，并核对事先标定的行号。
function compare(source,name,tests,reject,contract) {
    for (const ext of ['dll','wasm']) {
        const args = ['刻印',source,name,file(name+'.'+ext)]
        if (contract) args.push('--严约',contract)
        run(tool,args)
    }
    const input = JSON.stringify(tests.map(t => t.text))
    const reference = JSON.parse(run(tool,['批量判定',source,name],{input}))
    assert.equal(reference.length,tests.length)
    const {meta,decide} = loadTable(fs.readFileSync(file(name+'.wasm')))
    assert.equal(meta.name,name)
    for (const [i,{raw,text,row}] of tests.entries()) {
        const expected = {row,value:reference[i].Value,reason:reference[i].Why}
        assert.deepEqual(decide(...raw.map(BigInt)),expected)
        const cells = text.map((s,k) => meta.inputs[k].scale == null ? s : s.replace(/元$/,''))
        assert.deepEqual(decide(...cells),expected)
        for (const host of hosts) {
            const result = invoke(host,name,raw)
            assert.deepEqual(JSON.parse(result),expected,host[0]+' '+name+' '+text.join(' '))
        }
    }
    for (const [args,fail] of reject) {
        for (const host of hosts) invoke(host,name,args,fail)
    }
    console.log('通过  刻印',name,tests.length,'组有效输入，',reject.length,'组拒绝')
    return {meta,decide}
}
try {
    fs.mkdirSync(tables)
    prepare()
    const loan = compare('docs/借期.qm','借期',[
        {raw:[0,0],text:['学生','普通书'],row:2},
        {raw:[1,0],text:['教师','普通书'],row:3},
        {raw:[0,1],text:['学生','工具书'],row:1},
        {raw:[1,1],text:['教师','工具书'],row:1}
    ],[
        [[-1,0],/输入不合法/],[[0,2],/输入不合法/],[[1],/参数个数/],
        [['9223372036854775808',1],/64 位/],[[1,'1.0'],/十进制整数/]
    ],'docs/借期.qmc')
    assert.throws(() => loan.decide('新读者','工具书'),/枚举/)
    assert.throws(() => loan.decide(1,1),/64 位/)
    const price = compare('示例/精确计费.qm','寄费',[
        {raw:[0,-1],text:['自取','-0.01元'],row:1},
        {raw:[1,4998],text:['邮寄','49.98元'],row:2},
        {raw:[1,4999],text:['邮寄','49.99元'],row:3}
    ],[[[2,5000],/输入不合法/]])
    assert.equal(price.meta.inputs[1].scale,2)
    assert.equal(price.meta.outputScale,2)
    assert.throws(() => price.decide('邮寄','49.999'),/精度/)

    const source = file('远界.qm')
    fs.writeFileSync(source,String.raw`规则 远界（甲：整数，乙：整数，丙：整数，丁：整数，戊：整数，己：布尔） → 文本 {
    当 任意，任意，任意，任意，任意，假 则 “未启用” 因 “第六参数为假”
    当 任意，任意，任意，任意，未满 -9007199254740992，真 则 “负侧” 因 “低于边界”
    当 任意，任意，任意，任意，-9007199254740992 至 9007199254740992，真 则 “中间” 因 “包含两端”
    当 任意，任意，任意，任意，满 9007199254740993，真 则 "高\"侧" 因 "🙂换行\n第二行"
}
`,{flag:'wx'})
    // 第五、六个参数超过 Win64 的四个整数参数寄存器。大整数用十进制文本进入宿主。
    const test = (n,b,row) => ({raw:[1,2,3,4,n,b],text:['1','2','3','4',n,b?'真':'假'],row})
    compare(source,'远界',[
        test('9223372036854775807',0,1),
        test('-9223372036854775808',1,2),
        test('-9007199254740993',1,2),
        test('-9007199254740992',1,3),
        test('9007199254740992',1,3),
        test('9007199254740993',1,4),
        test('9223372036854775807',1,4)
    ],[[[1,2,3,4,0,2],/输入不合法/]])
    console.log('通过  直接嵌入',hosts.map(h=>h[0]).join('、'),'，行号、结果、依据与规则源一致')
} finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
}
