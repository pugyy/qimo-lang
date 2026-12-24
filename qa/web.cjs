const {chromium}=require('playwright-core'),assert=require('assert'),path=require('path'),{pathToFileURL}=require('url');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 const p=await browser.newPage({viewport:{width:1340,height:860},offline:true,acceptDownloads:true});
 p.on('pageerror',e=>console.error('error',e.message));p.on('console',c=>console.log(c.text().slice(0,220)));
 const click=async name=>p.getByRole('button',{name,exact:true}).click({timeout:3500});
 async function want(id,s){try{await p.waitForFunction(([id,s])=>document.getElementById(id).textContent.includes(s),[id,s],{timeout:4000})}catch(e){console.log(await p.locator('body').innerText());throw e}}
 await p.goto(pathToFileURL(path.resolve('契墨研习台.html')).href);
 await want('state','检查完成');
 await click('50元');await want('big','0元');await click('49元');await want('big','5元');
 await click('守约');await click('模拟误改');await want('result','E306');await want('result','50元');
 await click('检查');await want('state','检查完成');await click('测试');await want('result','E301');
 await click('对照');await click('对照变化');await want('result','0元 → 5元');
 await click('核对明细');await want('result','A002');
 p.on('dialog',d=>d.accept());
 await click('重置');await want('state','检查完成');await click('守约');await click('核对全部约定');await want('state','守约通过');
 await click('严守 · 查漏写');await want('state','严守通过');
 const contract=p.getByLabel('独立约定',{exact:true}),saved=await contract.inputValue();
 await contract.fill(saved.split('\n').filter(line=>!line.includes('员工')).join('\n'));
 await click('严守 · 查漏写');await want('result','E307');await want('result','员工');
 await contract.fill(saved);await click('严守 · 查漏写');await want('state','严守通过');
 await click('试判');await click('反推条件');await want('result','会员');await click('生成测试');await want('state','已生成边界快照');await click('追加到源码并测试');await want('result','边界快照');
 await click('助写');await click('生成提示词');await want('result','独立约定');
 const [f]=await Promise.all([p.waitForEvent('download'),click('代码卡片')]);assert(f.suggestedFilename().endsWith('.png'));
 for(let i=1;i<6;i++){await p.selectOption('#course',String(i));await want('state','检查完成');await click('▶ 运行');await want('state','运行完成');console.log(await p.locator('#result').innerText());await click('执行测试');await want('result','通过')}
 await click('借 3 册');await want('result','7册');
 await click('借 11 册');await want('result','E301');
 await click('借 10 册');await want('result','0册');
 await click('版权与许可');await want('rights','DXK');await want('rights','书面协议');await click('关闭');
 await p.selectOption('#course','0');await want('state','检查完成');await click('50元');await want('big','0元');
 if(process.env.QIMO_SHOT)await p.screenshot({path:process.env.QIMO_SHOT});
 await p.locator('#pane summary').click();await p.getByLabel('免邮门槛（元）').fill('60');await click('写回并对照');await want('result','59元');
 await p.setViewportSize({width:390,height:844});await click('夜读');assert(await p.evaluate(()=>document.body.scrollWidth<=390));
 console.log('PASS offline lab');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)})