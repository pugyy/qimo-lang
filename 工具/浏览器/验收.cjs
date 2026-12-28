'use strict'
// 在一个全新的离线浏览器上下文实跑本次生成的研习台与查表页。脚本不使用个人浏览资料。
const assert=require('node:assert/strict')
const {chromium}=require('playwright-core')
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {expected}=require('../刻印验收.cjs')
const [tool,lab,browser]=process.argv.slice(2).map(p=>path.resolve(p))
if(!tool || !lab || !browser) throw Error('用法  node 工具/浏览器/验收.cjs qimo.exe 离线研习台.html 浏览器可执行文件')
const base=path.resolve(__dirname,'../..')
const pageURL=pathToFileURL(path.join(base,'示例/跨语言嵌入/查表.html')).href
const sizes=[[320,568],[390,844],[600,800],[768,1024],[820,600],[980,680],[1366,768],[1920,1080]]
async function layout(p,ids) {
    for(const [width,height] of sizes) {
        await p.setViewportSize({width,height})
        const failures=await p.evaluate(names=>{
            const fail=[]
            if(document.documentElement.scrollWidth>innerWidth+1) fail.push('页面溢出')
            for(const id of names) {
                let el=document.getElementById(id)
                if(id==='selectLesson' && !el.offsetWidth) el=document.querySelector('aside')
                const box=el?.getBoundingClientRect()
                if(!box || box.width<1 || box.height<1 || box.x<-1 || box.right>innerWidth+1) fail.push(id)
            }
            return fail
        },ids)
        assert.deepEqual(failures,[],width+' 像素窗口 '+failures.join('、'))
    }
    await p.setViewportSize({width:1366,height:800})
}

async function lessons(p) {
    const button=name=>p.getByRole('button',{name,exact:true})
    async function result(re) {
        await p.waitForFunction(()=>!document.querySelector('#run').disabled &&
            /(?:ok|fail)/.test(document.querySelector('#status').className))
        assert.match(await p.locator('#log').innerText(),re)
    }
    await p.goto(pathToFileURL(lab).href+'#borrow')
    await result(/^7册$/)
    assert.equal(await p.locator('.shelf .spine:not(.gone)').count(),7)
    for(const [name,re] of [['借 10 册',/^0册$/],['借 11 册',/\.qm:4:5[\s\S]*E301/],
        ['把减号改成加号',/\.qm:5:5[\s\S]*E301/],['借 3 册',/^7册$/]]) {
        await button(name).click()
        await result(re)
    }
    await button('查看证明').click()
    await result(/已证 · 借出 · 借书\.qm:5:5[\s\S]*保证 结果 \+ 借阅 == 库存/)
    const [proof]=await Promise.all([p.waitForEvent('download'),button('保存证明 JSON').click()])
    assert.equal(proof.suggestedFilename(),'借书.proof.json')
    assert.equal(JSON.parse(fs.readFileSync(await proof.path(),'utf8')).条款[0].已证,true)
    await button('定位第 5 行').click()
    assert.equal(await p.locator('#code').evaluate(e=>e.value.slice(0,e.selectionStart).split('\n').length),5)
    await button('把减号改成加号').click()
    await result(/E301/)
    await button('查看证明').click()
    await result(/保留检查 · 借出 · 借书\.qm:5:5/)
    await layout(p,['run','test','code','log','selectLesson'])
    console.log('通过  离线研习台借书、契约位置、下载真实证明和修改后保留检查')
}

async function table(p,dir) {
    const input=path.join(dir,'寄费 📚.wasm')
    execFileSync(tool,['刻印','示例/精确计费.qm','寄费',input],{cwd:base,windowsHide:true})
    const id=n=>p.locator('#'+n)
    const show=async(name,value)=>{
        await id(name).waitFor({state:'visible'})
        await p.waitForFunction(([n,v])=>document.getElementById(n)?.textContent===v,[name,value])
    }
    async function check(row,value,reason) {
        await show('value',value)
        assert.equal(await id('row').textContent(),'命中第 '+row+' 行')
        assert.equal(await id('reason').textContent(),reason)
    }
    await p.goto(pageURL)
    await check(3,'60天','教学备课')
    await show('digest',expected.借期.wasm)
    await layout(p,['choose','submit','reset','field0','field1','value','digest'])
    await id('field1').selectOption('工具书')
    await id('submit').click()
    await check(1,'7天','工具书限借一周')
    await id('reset').click()
    await check(3,'60天','教学备课')
    await id('file').setInputFiles(input)
    await show('pendingDigest',expected.寄费.wasm)
    await id('cancelLoad').click()
    await check(3,'60天','教学备课')
    await id('file').setInputFiles(input)
    await show('pendingDigest',expected.寄费.wasm)
    await id('confirmLoad').click()
    await show('tableName','寄费')
    await show('digest',expected.寄费.wasm)
    await id('field0').selectOption('邮寄')
    await id('field1').fill('49.98')
    await id('field1').press('Enter')
    await check(2,'4.50元','未满 49.99 元，收取寄费')
    await id('field1').fill('49.999')
    await id('submit').click()
    await id('error1').waitFor({state:'visible'})
    assert.equal(await id('decision').isVisible(),false)
    await id('field1').fill('49.99')
    await id('submit').click()
    await check(3,'0.00元','书款满 49.99 元免邮')
    await id('file').setInputFiles({name:'空表.wasm',mimeType:'application/wasm',buffer:Buffer.alloc(0)})
    await id('alert').waitFor({state:'visible'})
    await show('tableName','寄费')
    await id('demo').click()
    await check(3,'60天','教学备课')
    console.log('通过  内置表、摘要确认与取消、金额边界、精度错误、键盘和载入失败')
}
async function main() {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qimo-offline-'))
    let engine
    try {
        engine=await chromium.launch({executablePath:browser,headless:true,chromiumSandbox:true,
            args:['--disable-background-networking','--disable-sync','--no-first-run']})
        const ctx=await engine.newContext({viewport:{width:1366,height:800},offline:true,locale:'zh-CN',acceptDownloads:true})
        const errors=[]
        ctx.on('request',req=>{if(/^https?:/i.test(req.url())) errors.push('离线页面发起网络请求')})
        for(const act of [lessons,table]) {
            const p=await ctx.newPage()
            p.setDefaultTimeout(20000)
            p.on('pageerror',e=>errors.push(e.message))
            try {
                await act(p,dir)
            } catch(err) {
                if(errors.length) console.error(errors)
                console.error((await p.locator('body').innerText()).slice(-580))
                throw err
            } finally {await p.close()}
        }
        await ctx.close()
        assert.deepEqual(errors,[])
        console.log('通过  浏览器',engine.version(),'两页分别验证',sizes.length,'个视口，全程离线')
    } finally {
        if(engine) await engine.close()
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})
    }
}
main().catch(err=>{console.error(err);process.exitCode=1})
