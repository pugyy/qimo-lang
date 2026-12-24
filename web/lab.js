'use strict';
const $=id=>document.getElementById(id),code=$('code');
let worker,ready=false,job=0,timer,tab='试判',base='',contract='',question='',goal='0元',params=[],table='',last='',title='',dirty=false;
let batch='订单号,身份,金额\nA001,会员,49\nA002,会员,50\nA003,普通,98\nA004,普通,99\nA005,员工,16\nA006,普通,-12';
let values=[],loaded=[],diffReport='',testDraft='';
function el(tag,text='',cls=''){const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n}
function btn(parent,label,fn,cls=''){const b=el('button',label,cls);b.onclick=fn;parent.append(b);return b}
function download(file,s){const u=URL.createObjectURL(typeof s=='string'?new Blob([s],{type:'text/plain;charset=utf-8'}):s);const a=el('a');a.href=u;a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(u),5000)}
function show(state,info='',bad=false,big=''){$('state').textContent=state;$('state').className=bad?'bad':'';$('result').textContent=info;$('big').textContent=big;$('extras').replaceChildren()}
function paint(){
 const s=code.value;const p=$('paint');p.replaceChildren();
 const pattern=/(#[^\n]*|\/\/[^\n]*|“[^”\n]*”|"(?:\\.|[^"\\\n])*"|\b[0-9]+(?:\.[0-9]+)?%?|单位|枚举|规则|判表|函数|断言|返回|测试|要求|保证|输出|未满|任意|当|满|因|则|若|否则|令|可变|且|或)/g;
 let off=0;for(const m of s.matchAll(pattern)){p.append(s.slice(off,m.index),el('span',m[0],/^[#/]/.test(m[0])?'comment':/^[“"]/.test(m[0])?'lit':/^\d/.test(m[0])?'num':'kw'));off=m.index+m[0].length}
 p.append(s.slice(off)+'\n');$('gutter').textContent=s.split('\n').map((_,i)=>i+1).join('\n')+'\n\n';sync()
}
function sync(){$('paint').scrollTop=$('gutter').scrollTop=code.scrollTop;$('paint').scrollLeft=code.scrollLeft;const pre=code.value.slice(0,code.selectionStart);$('pos').textContent=(pre.split('\n').length)+' 行 · '+[...pre.slice(pre.lastIndexOf('\n')+1)].length+' 列'}
function stale(){job++;clearTimeout(timer);show('已修改，请重新验证');dirty=true}
code.oninput=()=>{paint();stale()};code.onscroll=code.onkeyup=code.onclick=sync;
code.onkeydown=e=>{if(e.key==='Tab'){e.preventDefault();code.setRangeText('    ',code.selectionStart,code.selectionEnd,'end');code.oninput()}if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();run('运行')}};
function boot(){
 ready=false;
 if(worker)worker.terminate();
 const js=$('gort').textContent+'\n'+"onmessage=async e=>{\n const {id,request,boot}=e.data;\n if(boot){\n  try{\n   const bytes=Uint8Array.from(atob(boot),c=>c.charCodeAt(0));\n   const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));\n   const go=new Go();\n   const mod=await WebAssembly.instantiate(await new Response(stream).arrayBuffer(),go.importObject);\n   go.run(mod.instance);postMessage({ready:true});\n  }catch(err){throw err}\n }else{postMessage({id,op:request.Op,data:JSON.parse(qimoLab(JSON.stringify(request)))})}\n}";
 const url=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));
 worker=new Worker(url);URL.revokeObjectURL(url);
 worker.onerror=e=>{clearTimeout(timer);$('runtime').textContent='编译器已停止';ready=false;show('无法运行',e.message||'请用新版 Edge 或 Chrome 打开',true)};
 worker.onmessage=e=>{
  if(e.data.ready){ready=true;$('runtime').textContent='本地编译器已就绪';run('检查');return}
  if(e.data.id!==job)return;clearTimeout(timer);
  const {op,data:r}=e.data;
  if(r.Error){show('未通过',r.Error,true);return}
  if(r.Params&&r.Tables&&op!=='提示词'){
   const selected=r.Tables.includes(table)?table:r.Tables[0];
   if(table!==selected||JSON.stringify(params)!==JSON.stringify(r.Params)){params=r.Params;table=selected;values=params.map(p=>p.Names?(p.Names.includes('会员')?'会员':p.Names[0]):'50'+(p.Type==='整数'?'':p.Type))}
   loaded=r.Tables;render();
  }else if(op==='检查'){params=[];loaded=[];table='';render()}
  if(op==='试判'){
    const a=r.Cases[0];show('命中规则',a.Why+'\n'+a.Source,false,a.Value);
  }else if(op==='生成测试'){
    testDraft=r.Tests;show('已生成边界快照',testDraft);
    btn($('extras'),'下载测试',()=>download('边界测试.qm',testDraft));
    btn($('extras'),'追加到源码并测试',()=>{code.value+='\n'+testDraft;code.oninput();run('测试')})
  }else if(op==='提示词'){
    show('提示词已生成，未发送',r.Prompt);
    btn($('extras'),'复制提示词',async()=>{try{await navigator.clipboard.writeText(r.Prompt);$('state').textContent='已复制'}catch{download('提示词.txt',r.Prompt)}})
  }else if(op==='对照'){
    diffReport=r.Log+'\n'+r.Changes.map(x=>x.Area+'\n'+x.Before+' → '+x.After+'　'+x.OldReason+' → '+x.Reason).join('\n\n');
    show('基线 → 当前版本',diffReport);btn($('extras'),'下载对照',()=>download('变更报告.txt',diffReport))
   }else if(op==='影响'){
    show('逐行核对结果',r.Log);btn($('extras'),'下载影响清单',()=>download('影响清单.txt',r.Log))
  }else if(op==='守约'||op==='严守'){
    const text=r.Log+'\n\n源码 SHA-256  '+r.Signature+'\n\n本记录只检查列明的判表区域，未签名。';
    show(op+'通过',text);btn($('extras'),'保存核对记录',()=>download('守约记录.txt',text))
  }else{show(op+'完成',r.Log)}
 };
 worker.postMessage({boot:$('engine').textContent})
}
function run(op){
 if(!ready){show('编译器正在启动');return}
 const id=++job;clearTimeout(timer);
 const request={Op:op,Source:code.value,Contract:contract,Baseline:base,Inputs:[values],Table:['提示词','运行','测试','守约','严守','检查'].includes(op)?'':table,Question:op==='反推'?goal:op==='影响'?batch:question};
 show('正在'+op+'…');
 timer=setTimeout(()=>{worker.terminate();ready=false;show('已停止耗时过长的操作','可修改源码后重启编译器',true);btn($('extras'),'重启',boot)},8000);
 worker.postMessage({id,request})
}
function box(root,text,rows,fn,label){const a=el('textarea','','box');a.setAttribute('aria-label',label);a.rows=rows;a.spellcheck=false;a.value=text;a.oninput=()=>{fn(a.value);stale()};root.append(a)}
function render(){
 const nav=$('nav'),p=$('pane');nav.replaceChildren();p.replaceChildren();
 for(const k of ['试判','守约','对照','助写','练习'])btn(nav,k,()=>{tab=k;render();show(k+' · 等待操作')},k===tab?'chosen':'')
 const desc=t=>p.append(el('p',t));const actions=()=>{let a=el('div','','actions');p.append(a);return a}
 if(tab==='试判'){
  if(!params.length){desc('先写一张规则表并检查，或直接运行左侧程序。');btn(p,'检查规则表',()=>run('检查'));return}
  const choices=actions();
  if(loaded.length>1){const s=el('select');loaded.forEach(k=>s.add(new Option(k,k)));s.value=table;s.onchange=()=>{table=s.value;run('生成测试')};choices.append(s)}else choices.append(el('b',table));
  if(table==='运费'&&params.length===2)for(const n of [49,50,51,99])btn(choices,n+'元',()=>{values[1]=n+'元';render();run('试判')})
  const f=el('div','','field');p.append(f);
  params.forEach((d,i)=>{let t=el('label',d.Name+' · '+d.Type),a=el(d.Names?'select':'input');if(d.Names)d.Names.forEach(k=>a.add(new Option(k,k)));a.value=values[i];a.oninput=()=>{values[i]=a.value;show('输入已变更')};t.append(a);f.append(t)});
  if($('course').value==='0'&&table==='运费'){
   const pat=/当 会员，0元 至 (\d+)元 则 (\d+)元 因 “会员基础运费”\n    当 会员，满 (\d+)元 则 0元 因 “会员满 (\d+) 元免邮”/;
   const found=code.value.match(pat);
   if(found){const area=el('details'),t=el('summary','可视化修改会员规则');area.append(t);p.append(area);
    const v=el('div','','field');area.append(v);
    const number=(name,val)=>{let l=el('label',name),x=el('input');x.type='number';x.value=val;l.append(x);v.append(l);return x};
    const cap=number('免邮门槛（元）',found[3]),cost=number('基础运费（元）',found[2]);
    btn(area,'写回并对照',()=>{let n=Number(cap.value),price=Number(cost.value);
     if(!Number.isSafeInteger(n)||!Number.isSafeInteger(price)||n<1||price<0||cost.value===''){show('请输入整数门槛和非负整数运费','',true);return}
     if(!pat.test(code.value)){show('源码已经改变，请重新检查', '',true);return}
     code.value=code.value.replace(pat,'当 会员，0元 至 '+(n-1)+'元 则 '+price+'元 因 “会员基础运费”\n    当 会员，满 '+n+'元 则 0元 因 “会员满 '+n+' 元免邮”');code.oninput();tab='对照';render();run('对照')
    });area.append(document.createElement('br'))
   }
  }
  let a=actions();btn(a,'试判',()=>run('试判'),'primary');btn(a,'生成测试',()=>run('生成测试'));
  p.append(document.createElement('br'));const b=el('div','','row');p.append(b);const g=el('input');g.setAttribute('aria-label','反推目标');g.value=goal;g.oninput=()=>goal=g.value;b.append(g);
  btn(b,'反推条件',()=>run('反推')).style.flexShrink=0
 }else if(tab==='守约'){
  desc('把需求单独保存。修改源码时，下面的区域约定保持独立。');
  box(p,contract,7,x=>contract=x,'独立约定');let a=actions();
  btn(a,'核对全部约定',()=>run('守约'),'primary');btn(a,'严守 · 查漏写',()=>run('严守'));btn(a,'保存约定',()=>download('独立约定.qmc',contract));btn(a,'载入约定',()=>openFile('.qmc,.txt',s=>{contract=s;stale();render()}));
  if($('course').value==='0')btn(a,'模拟误改',mistake)
 }else if(tab==='对照'){
  desc('下面是保留的基线。将它与左侧编辑中的同名判表比较。');
  box(p,base,6,x=>base=x,'基线源码');const a=actions();
  btn(a,'对照变化',()=>run('对照'),'primary');btn(a,'用当前版本作基线',()=>{base=code.value;render();show('已更新基线')});
  if($('course').value==='0')btn(a,'模拟误改',mistake)
  p.append(document.createElement('br'));desc('明细第一列为编号，其他列与规则参数同名。');
  box(p,batch,3,x=>batch=x,'CSV 明细');const b=actions();
  btn(b,'核对明细',()=>run('影响'),'primary');btn(b,'导入 CSV',()=>openFile('.csv',s=>{batch=s;stale();render()}));
 }else if(tab==='助写'){
  desc('输入需求，生成包含独立约定的模型提示词。网页不会联网发送。');
  box(p,question,5,x=>question=x,'业务需求');const a=actions();
  btn(a,'生成提示词',()=>run('提示词'),'primary');btn(a,'载入草稿并守约',()=>openFile('.qm,.txt',s=>{if(!confirm('使用新草稿替换左侧源码？约定和基线会保留。'))return;code.value=s;code.oninput();tab='守约';render();run('守约')}))
 }else{
  desc(samples[$('course').value].task);const a=actions();
  if(samples[$('course').value].file==='借书.qm'){
   const change=n=>{
    const lastCall=/^输出（借出（10册，\d+册））$/m;
    if(!lastCall.test(code.value)){show('找不到原练习的输出行，请直接修改源码或重置练习');return}
    code.value=code.value.replace(lastCall,'输出（借出（10册，'+n+'册））');code.oninput();run('运行')
   };
   for(const n of [3,10,11])btn(a,'借 '+n+' 册',()=>change(n),n===3?'primary':'');
  }
  btn(a,'运行',()=>run('运行'),'primary');btn(a,'执行测试',()=>run('测试'));btn(a,'下一课',()=>load((Number($('course').value)+1)%samples.length))
 }
}
function mistake(){
 const changed=code.value.replace('至 49元','至 50元').replace('满 50元','满 51元');
 if(changed===code.value){show('请重置第一课后再试');return}
 code.value=changed;code.oninput();run(tab)
}
function openFile(accept,ok){
 const f=el('input');f.type='file';f.accept=accept;f.onchange=async()=>{if(!f.files.length)return;const file=f.files[0];if(file.size>100000){show('文件超过 100000 字节','',true);return}ok(await file.text(),file.name)};f.click()
}
function load(i,force=false){
 if(!force&&dirty&&!confirm('当前编辑尚未备份，确定切换？')){$('course').value=last;return}
 $('course').value=last=String(i);const s=samples[i];
 $('title').textContent=s.title;$('lesson').textContent=s.lesson;title=s.file;$('filename').textContent=title;
 code.value=base=s.src;contract=s.contract||'';question=s.request||'';tab=i===0?'试判':'练习';params=[];table='';goal='0元';code.scrollTop=code.scrollLeft=0;dirty=false;paint();render();if(ready)run('检查')
}
$('open').onclick=()=>openFile('.qm,.txt',(s,name)=>{if(dirty&&!confirm('替换当前源码？'))return;code.value=s;title=name;$('filename').textContent=name;table='';code.oninput();run('检查')});
$('save').onclick=()=>download(title,code.value);
$('theme').onclick=()=>{$('theme').textContent=document.body.classList.toggle('night')?'日阅':'夜读'};
$('help').onclick=()=>$('manual').showModal();$('closeHelp').onclick=()=>$('manual').close();
$('card').onclick=()=>{
 const lines=(code.value.substring(code.selectionStart,code.selectionEnd)||code.value).split('\n').slice(0,22);
 const c=el('canvas');c.width=1500;c.height=320+lines.length*54;const g=c.getContext('2d');
 g.fillStyle='#f5f2e8';g.fillRect(0,0,c.width,c.height);g.fillStyle='#173c36';g.fillRect(38,38,c.width-76,c.height-76);
 g.fillStyle='#be432e';g.fillRect(91,88,79,79);g.fillStyle='#fff5de';g.font='bold 50px SimSun';g.fillText('契',105,146);
 g.font='bold 42px Microsoft YaHei';g.fillText('契墨　/　'+title,206,141,1130);g.font='32px Consolas,Microsoft YaHei';
 lines.forEach((x,i)=>{g.fillStyle='#83ada3';g.fillText(String(i+1).padStart(2,'0'),92,237+i*54);g.fillStyle=x.trim().startsWith('#')?'#9ac6ab':'#fff4db';g.fillText(x,180,237+i*54,1210)});
 g.fillStyle='#95bcb3';g.font='24px Microsoft YaHei';g.fillText('QIMO    /    V1.0.0       中文规则 · 可执行的约定      © 2026 DXK (pugyy) · github.com/pugyy/qimo-lang',91,c.height-81);
 c.toBlob(b=>download('契墨代码.png',b))
};
samples.forEach((s,i)=>$('course').add(new Option('0'+(i+1)+'　'+s.label,i)));
$('course').onchange=e=>load(Number(e.target.value));$('reset').onclick=()=>load(Number($('course').value));
document.querySelectorAll('[data-op]').forEach(b=>b.onclick=()=>run(b.dataset.op));
$('copyright').onclick=()=>$('rights').showModal();
$('closeRights').onclick=()=>$('rights').close();
load(location.hash==='#borrow'?samples.findIndex(s=>s.file==='借书.qm'):0,true);boot();
