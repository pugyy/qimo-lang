"use strict";
(() => {
  // 离线副本只包含发行模板。首屏交互之前取快照，避免把任何个人草稿或明细一起保存。
  const cleanPage = "<!doctype html>\n"+document.documentElement.outerHTML;
  const $ = id => document.getElementById(id);
  const create = (tag, text="", cls="") => {
    const node=document.createElement(tag);
    node.textContent=text;
    if (cls) node.className=cls;
    return node;
  };
  const click = (parent, name, act, cls="btn") => {
    const b=create("button",name,cls);
    b.type="button"; b.addEventListener("click",act);
    parent.append(b);
    return b;
  };
  const samples=JSON.parse($("examples").textContent);
  const state=new Map(), code=$("code"), paint=$("paint"), gutter=$("numbers");
  const workerURL=URL.createObjectURL(new Blob([$("worker").textContent],{type:"text/javascript"}));
  const mobile=matchMedia("(max-width:820px)");
  let ex, doc, tab="结果", worker, timer, pending, ready=false, initialized=false;
  let marked=0, toastTimer, busy=false, composing=false, pendingScroll=0, dict;
  let sz=parseInt(getComputedStyle(code).fontSize,10);
  const status=(s,cls="")=>{
    $("status").className="indicator "+cls;
    $("status").textContent=s;
  };
  const tip=s=>{
    clearTimeout(toastTimer); $("toast").textContent=s; $("toast").hidden=false;
    toastTimer=setTimeout(()=>$("toast").hidden=true,2600);
  };
  function download(name, body, type="text/plain;charset=utf-8") {
    const link=create("a"), url=URL.createObjectURL(new Blob([body], {type}));
    link.href=url; link.download=name; document.body.append(link); link.click(); link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function copy(s) {
    if (!s) {tip("没有可复制的内容"); return}
    try { await navigator.clipboard.writeText(s); tip("已复制"); }
    catch {
      const box=create("textarea");box.value=s;
      box.style.cssText="position:fixed;top:0;left:0;opacity:0";
      document.body.append(box); box.select();
      let ok=false;
      try {ok=document.execCommand("copy")} catch {}
      box.remove(); tip(ok?"已复制":"请选中文字后按 Ctrl + C");
    }
  }
  function openFile(accept,done) {
    const box=$("chooser"); box.accept=accept;box.value="";
    box.onchange=async()=>{
      const origin=doc, f=box.files[0];
      if (!f) return;
      if(f.size>262144){tip("文件超过 256 KiB，请使用桌面版。");return}
      try {
        const s=new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer()).replace(/\r\n?/g,"\n");
        if (s.includes("\0")) throw Error("需要纯文本");
        if(origin!==doc){tip("练习已切换，请重新选择文件。");return}
        done(s,f.name);
      }catch{tip("请打开 UTF-8 文本文件。")}
    };
    box.click();
  }
  function setBusy(v) {
    busy=v;
    $("stop").hidden=!v; $("run").hidden=v;
    for (const id of ["format","check","test","wasm"]) $(id).disabled=v||!ready;
    $("run").disabled=!ready;
    $("tools").querySelectorAll("button").forEach(b=>b.disabled=v);
  }
  function setLog(title,body="",cls="",brief=false) {
    status(title,cls);
    $('explain').hidden=true;
    $("log").className=cls==="fail"?"wrong":brief?"simple":"";
    $("log").textContent=body;
    $("extra").replaceChildren();
    $("timing").textContent="";
  }
  function inputChanged() {
    doc.version++;
    if(!busy && doc.logged!==undefined) {
      setLog("输入已改，结果待更新","请重新执行以核对当前输入。");
      if(marked){marked=0;paintCode()}
    }
  }
  function detach() {
    clearTimeout(timer);
    worker?.terminate(); worker=null; ready=false;
    if(pending){const cb=pending;pending=null;cb({aborted:true})}
    setBusy(false);
  }
  function restart(reason) {
    detach();
    setLog(reason,"源码仍在，可以继续修改后再运行。","fail");
    boot();
  }
  function boot() {
    const broken = msg => {
      detach();
      setLog("编译器无法启动",msg,"fail");
      click($("extra"),"重新加载",boot);
    };
    try {
      const w=worker=new Worker(workerURL);
      w.onerror=e=>{if(w===worker)broken(e.message||"浏览器不允许创建本地工作线程。可改用桌面版。")};
      w.onmessage=({data})=>{
        if(w!==worker)return;
        clearTimeout(timer);
        if (data.initError){broken(data.err);return}
        if (data.ready) {
          ready=true; setBusy(false);
          if(!initialized) {
            initialized=true;
            if(doc.code===ex.code && !ex.blank && doc.input===(ex.input||'') && !doc.argv) run("运行",{auto:true});
            else setLog("就绪","点击运行，或按 Ctrl + Enter。");
          }
        } else if (pending){
          const cb=pending; pending=null;
          setBusy(false);cb(data);
        }
      };
      setBusy(false);
      timer=setTimeout(()=>broken("编译器加载超时。"),15000);
      w.postMessage({init:true,data:$("compiler").textContent.trim(),hash:$("compiler").dataset.hash});
    } catch(e){broken(e.message)}
  }
  function exec(mode,source,params=[],io={}) {
    if(!ready || busy){tip(busy?"有程序正在运行，请先停止。":"正在准备编译器。");return Promise.resolve({aborted:true})}
    setBusy(true);
    return new Promise(resolve=>{
      pending=resolve;
      timer=setTimeout(()=>restart("已在 8 秒上限停止本次执行"),8000);
      worker.postMessage({mode,source,params,file:doc.file,...io});
    });
  }
  $("stop").onclick=()=>restart("已停止");
  const ms=n=>n<1?"<1 ms":Math.round(n)+" ms";
  function shelf(text,mode) {
    // 插图只解释已知借书练习的实际输出。任何其他源码均按原样展示输出。
    if(ex.id!=="borrow" || mode!=="运行" || tab!=="结果")return;
    const found=doc.code.match(/输出（借出（10册，(\d+)册））/);
    if(!found || doc.code!==ex.code.replace("输出（借出（10册，3册））",found[0]))return;
    const used=Number(found[1]),left=Number(text.replace(/册$/,""));
    if(!Number.isInteger(left) || left<0 || used<=0 || left+used!==10)return;
    const group=$("explain");
    group.replaceChildren();
    const art=group.appendChild(create("div","","shelf"));
    art.setAttribute("aria-hidden","true");
    for(let i=0;i<10;i++){
      const book=art.appendChild(create("i","","spine"+(i>=left?" gone":"")));
      book.style.setProperty("--h",[78,87,82,75,90,85,78,83,90,74][i]+"%");
    }
    const labels=group.appendChild(create("div","","legend"));
    labels.append(create("span","在架 "+left+" 册"),create("span","借出 "+used+" 册","borrowed"));
    const checks=group.appendChild(create("div","","proof"));
    click(checks,"要求通过  ·  0 < "+used+" ≤ 10",()=>locate(code,4,5),"");
    click(checks,"保证通过  ·  "+left+" + "+used+" = 10",()=>locate(code,5,5),"");
    group.hidden=false;
  }
  function show(result,mode,origin) {
    if(result.aborted || origin!==doc) return;
    let text=(result.out||"")+(result.err ? (result.out&&!result.out.endsWith("\n")?"\n":"")+result.err:"");
    text=text.replace(/\r\n/g,"\n").replace(/\n$/,"");
    const ok=result.code===0;
    const brief=ok&&mode==="运行"&&text.trim()&&Array.from(text).length<=10&&!text.includes("\n");
    if(!text)text=ok ? (mode==="测试"?"测试通过":"程序正常结束，没有标准输出。") : "退出码 "+result.code;
    const title=ok ? (mode==="运行"?"运行完成":mode==="检查"||mode==="测试"?mode+"通过":mode+"完成") : (mode==="运行"?"运行未通过":mode+"未通过");
    setLog(title,text,ok?"ok":"fail",brief);
    if(ok)shelf(text,mode);
    if(result.ms!=null)$("timing").textContent=(result.duration==null ? ms(result.ms) : "编译 "+ms(result.ms)+" · 执行 "+ms(result.duration));
    if(!ok) {
      // 先定位编译器或运行库的诊断，避免用户程序打印的坐标抢走焦点。
      const diagnostics=result.err||text;
      const escaped=origin.file.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
      const named=["运行","测试","检查","体检","下载模块"].includes(mode) &&
        new RegExp("("+escaped+"):(\\d+)(?::(\\d+))?").exec(diagnostics);
      const loc=named || /(草稿\.qm|约定\.qmc|原稿\.qm):(\d+)(?::(\d+))?/.exec(diagnostics);
      if(loc) {
        const isCode=!!named || loc[1]==="草稿.qm";
        if(isCode) {marked=+loc[2];paintCode()}
        click($("extra"),"定位"+(isCode?"":loc[1])+"第 "+loc[2]+" 行",()=>{
          if(isCode) locate(code,+loc[2],+loc[3]||1);
          else {chooseTab(loc[1]==="约定.qmc"?"守约":"对照");locate($("aux"),+loc[2],+loc[3]||1)}
        },"fail");
      }
      const id=/\[(E\d{3})\]/.exec(diagnostics);
      if(id) click($("extra"),"查 "+id[1],()=>reference(id[1]));
    } else if(mode==="生成测试") {
      click($("extra"),"追加到源码",()=>{if(!code.value.includes(text)){replaceCode(code.value.trimEnd()+"\n\n"+text+"\n");code.scrollTop=code.scrollHeight;sync();tip("已追加，请点测试核对。")}else tip("源码中已有这些测试。")});
    }
    if(["对照","影响","生成测试","助写","严守","审稿","守约","反推","求变"].includes(mode)&&ok)
      click($("extra"),"保存"+(mode==="生成测试"?"测试":"记录"),()=>download(mode+(mode==="生成测试"?".qm":".txt"),text+"\n"));
  }
  const keys=new Set(("单位 枚举 结构 联合 函数 操作 常量 令 可变 若 否则 遍历 当 在 返回 接 跳出 继续 选择 测试 断言 分辨 要求 保证 原值 失败时 失败原因 结果 真 假 且 或 非 空 判表 规则 则 因 据 任意 满 未满 至 至多 超过 穷举 穷举分区 趋势 随 不增 不减 精度 流程 起点 终点 经 权限 测试权限 引入 私有 为 函 使用").split(" "));
  const token=/#[^\n]*|\/\/[^\n]*|"(?:\\.|[^"\\])*"?|“(?:\\.|[^”\\])*”?|\d+(?:\.\d+)?(?:%|[年月日])?|[\p{L}_][\p{L}\d_]*|[→×÷≥≤≠><=!+*%/\-▷]+/gu;
  const escapeText=s=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  function lineHTML(s,num) {
    let col=0,html="";
    for(const x of s.matchAll(token)) {
      const t=x[0], begin=x.index, end=begin+t.length;
      const k=/^(#|\/\/)/.test(t)?"c":/^["“]/.test(t)?"s":keys.has(t)?"k":/^\d/.test(t)?"n":/^[→×÷≥≤≠><=!+*%/\-▷]/.test(t)?"o":/[（(]/.test(s[end]||"")?"f":"";
      html+=escapeText(s.slice(col,begin));
      html+=k?'<span class="'+k+'">'+escapeText(t)+'</span>':escapeText(t);
      col=end;
    }
    html+=escapeText(s.slice(col));
    return marked===num ? '<span class="err">'+html+'</span>' : html;
  }
  function paintCode() {
    const s=code.value,plain=s.length>80000||composing, lines=s.split("\n");
    $("edit").classList.toggle("plain",plain);
    if (!plain) paint.innerHTML=lines.map((s,i)=>lineHTML(s,i+1)).join("\n")+"\n";
    gutter.innerHTML=(lines.length<8000 ? lines.map((_,i)=>'<div'+(marked===i+1?' class="mark"':'')+'>'+(i+1)+'</div>').join("") : "")+'<div>&nbsp;</div><div>&nbsp;</div><div>&nbsp;</div>';
    $("dirty").textContent=doc.code===doc.saved?"":"•";
    sync(); pos();
  }
  function sync() {
    paint.style.width=code.clientWidth+"px";paint.style.height=code.clientHeight+"px";
    gutter.scrollTop=paint.scrollTop=code.scrollTop;
    paint.scrollLeft=code.scrollLeft;
  }
  function pos() {
    const s=code.value.slice(0,code.selectionStart), j=s.lastIndexOf("\n");
    $("pos").textContent="第 "+s.split("\n").length+" 行，第 "+(Array.from(s.slice(j+1)).length+1)+" 列";
  }
  function locate(target,line,col) {
    if(!target)return;
    const lines=target.value.split("\n");
    const start=lines.slice(0,line-1).reduce((n,s)=>n+s.length+1,0), row=lines[line-1]||"";
    const offset=start+Array.from(row).slice(0,col-1).join("").length;
    target.focus({preventScroll:true});
    target.setSelectionRange(offset,Math.min(target.value.length,start+row.length));
    const h=parseFloat(getComputedStyle(target).lineHeight);
    target.scrollTop=Math.max(0,(line-1)*h-target.clientHeight/3);
    target.scrollLeft=0;
    target.scrollIntoView({block:"nearest"});
  }
  function updateCode() {
    if(doc.code!==code.value && doc.meta) {
      doc.meta=null;
      if(tab==="对照"||tab==="判表")chooseTab(tab);
    }
    doc.code=code.value;
    marked=0;paintCode();
    if(doc.logged!==undefined && doc.code!==doc.logged){
      status("源码已改，结果待更新");$("explain").hidden=true;$("timing").textContent="";
      $("extra").replaceChildren();
    }
    updateTry();
  }
  function replaceCode(s,a=0,b=code.value.length) {
    const top=code.scrollTop, left=code.scrollLeft;
    code.focus({preventScroll:true});code.setSelectionRange(a,b);
    if(!document.execCommand("insertText",false,s)){
      code.setRangeText(s,a,b,"end");updateCode();
    }
    code.scrollTop=top;code.scrollLeft=left;sync();
  }
  function indent(back) {
    const a=code.selectionStart,b=code.selectionEnd,s=code.value;
    if(!back && !s.slice(a,b).includes("\n")){replaceCode("    ",a,b);return}
    const start=s.lastIndexOf("\n",a-1)+1;
    const end=b>a && s[b-1]==="\n" ? b-1 : b;
    const raw=s.slice(start,end);
    const value=back ? raw.replace(/^(?: {1,4}|\t)/gm,"") : raw.replace(/^/gm,"    ");
    replaceCode(value,start,end);
    code.setSelectionRange(start,start+value.length);
  }
  code.addEventListener("scroll",sync);
  code.addEventListener("input",updateCode);
  code.addEventListener("compositionstart",()=>{composing=true;paintCode()});
  code.addEventListener("compositionend",()=>{composing=false;paintCode()});
  let escapeTab=false;
  code.addEventListener("keydown",e=>{
    if(e.isComposing||composing||e.ctrlKey||e.metaKey)return;
    if(e.key==="Tab" && escapeTab){escapeTab=false;return}
    escapeTab=e.key==="Escape"&&!busy;
    if(escapeTab){tip("再按 Tab 即可移出编辑器。");return}
    if(e.key==="Tab"&&!e.altKey){e.preventDefault();indent(e.shiftKey)}
    if(e.key==="Enter"&&!e.shiftKey){
      const line=code.value.slice(0,code.selectionStart).split("\n").pop();
      const pad=line.match(/^[\t ]*/)[0]+(line.trimEnd().endsWith("{")?"    ":"");
      if(pad){e.preventDefault();replaceCode("\n"+pad,code.selectionStart,code.selectionEnd)}
    }
  });
  code.addEventListener("keyup",pos);
  code.addEventListener("click",pos);
  code.addEventListener("select",pos);
  addEventListener("resize",()=>{cancelAnimationFrame(pendingScroll);pendingScroll=requestAnimationFrame(sync)});
  new ResizeObserver(sync).observe(code);
  function setSize(n) {
    sz=Math.max(12,Math.min(n,25));document.documentElement.style.setProperty("--sz",sz+"px");sync();
  }
  $("sizeDown").onclick=()=>setSize(sz-1);$("sizeUp").onclick=()=>setSize(sz+1);
  function words(line) {
    const list=[];
    for (const part of line.matchAll(/"(?:[^"\\]|\\.)*"|“[^”]*”|[^\s"“”]+|["“”]/gu)) {
      const x=part[0];
      if(x.length===1&&/["“”]/.test(x))throw Error("请补全参数两侧的引号。");
      list.push(x[0]==='"'?JSON.parse(x):x[0]==="“"?x.slice(1,-1):x);
    }
    return list;
  }
  function showProof(result,origin) {
    // 只从编译器的结构化输出读取证明。保留未证明的条款，也允许下载原始结论。
    let report;
    try { report=JSON.parse(result.out); } catch { return false; }
    const short=site=>site.startsWith(":工程/")?site.slice(4):site;
    if(result.code){
      if(report?.schema==="qimo/check/1" && report.diagnostics?.length){
        const err=report.diagnostics.map(d=>{
          const at=d.file?short(d.file)+":"+d.line+":"+d.column+"  ":"";
          return at+d.message+" ["+d.code+"]";
        }).join("\n");
        show({...result,err,out:""},"体检",origin);
        return true;
      }
      return false;
    }
    if(!Array.isArray(report?.条款))return false;
    const rows=[], links=[];
    for(const item of report.条款){
      const at=short(item.位置), pos=/:(\d+):(\d+)$/.exec(at);
      rows.push((item.已证?"已证":"保留检查")+" · "+item.函数名+" · "+at+"\n"+item.条文+"\n"+item.说明);
      if(pos && links.length<12)links.push([Number(pos[1]),Number(pos[2])]);
    }
    rows.push(...report.全域已证.map(x=>"全域已证 · "+x),...report.提示);
    if(!rows.length)rows.push("没有需要证明的保证。试试「借书与契约」的第 5 行。");
    const title=report.总计?"静态证明 "+report.已证+" / "+report.总计:"静态证明";
    rows.push("证明假定调用满足要求。网页运行时仍会逐次检查契约。");
    setLog(title,rows.join("\n\n"),"ok");
    const extra=$("extra");
    for(const [line,col] of links)click(extra,"定位第 "+line+" 行",()=>locate(code,line,col));
    click(extra,"保存证明 JSON",()=>download(origin.file.replace(/\.qm$/i,"")+".proof.json",result.out,"application/json"));
    return true;
  }
  async function run(mode,options={}) {
    if(busy||!ready){tip(busy?"请先停止当前执行。":"正在准备编译器。");return}
    const origin=doc, before=code.value, version=doc.version;
    let source=before, params=[], io={};
    try {
      if (mode==="运行"||mode==="测试") io={input:doc.input,args:words(doc.argv)};
      if (mode==="助写") source=doc.request;
      if (["对照","影响","变更单"].includes(mode)) {
        if(mode==="变更单"&&doc.withSpec&&!doc.agreement.trim())throw Error("请先在「守约」填写人工约定。");
        source=JSON.stringify({旧:doc.base,新:before,明细:doc.csv,约:doc.withSpec?doc.agreement:"",限改:doc.approval.trim()?doc.approval:undefined});
      }
      if (["守约","严守","审稿"].includes(mode)) source=JSON.stringify({新:before,约:doc.agreement});
      if (["试判","反推","求变","趋势","生成测试","对照","影响","变更单"].includes(mode)) {
        if(!doc.table.trim()) throw Error("请填写规则或判表名，或点击「识别」从当前源码选取。");
        params.push(doc.table.trim());
      }
      if (["反推","求变"].includes(mode)) params.push(doc.goal);
      if (["试判","求变"].includes(mode)) params.push(...words(doc.values));
      if (mode==="求变"&&doc.fixed.trim()) params.push("--固定",...words(doc.fixed));
    } catch(e){setLog("请核对输入",e.message,"fail");return}
    if(marked){marked=0;paintCode()}
    if(options.main && tab!=="结果") chooseTab("结果");
    setLog("正在"+mode,"");
    const result=mode==="证明"?await exec("体检",source,["--json"]):await exec(mode,source,params,io);
    if(result.aborted || origin!==doc)return;
    if(before!==doc.code){setLog("源码已更新","已忽略旧稿的结果，请重新执行。");return}
    if(version!==doc.version){setLog("输入已更新","已忽略旧输入的结果，请重新执行。");return}
    origin.logged=before;
    if(mode==="证明" && showProof(result,origin)){
      if(mobile.matches)$("readout").scrollIntoView({block:"nearest"});
      return;
    }
    if(result.code===0 && mode==="下载模块") {
      download(doc.file.replace(/\.qm$/i,"")+".wasm",result.binary,"application/wasm");
      setLog("已导出模块",result.binary.byteLength.toLocaleString()+" 字节\n在支持 WASI Preview 1 的环境运行，入口为 _start。","ok");
      return;
    }
    if(result.code===0 && mode==="格式") {
      const changed=code.value!==result.out;
      if(changed){replaceCode(result.out);origin.logged=result.out}
      setLog("格式化完成",changed?"已整理缩进和标点。按 Ctrl + Z 可以撤销。":"格式已经一致。","ok");
      return;
    }
    if(result.code===0 && mode==="判表") {
      doc.meta=JSON.parse(result.out);
      if(!doc.meta.length){setLog("未发现判表","选择「规则与反推」查看一份用中文编写的规则。");return}
      if(!doc.meta.some(t=>t.名===doc.table)) doc.table=doc.meta[0].名;
      chooseTab(tab);
      const t=doc.meta.find(t=>t.名===doc.table);
      const summary=doc.meta.map(t=>t.名+"（"+t.参数.join("，")+"）\n可得 "+t.可得.join("、")).join("\n\n");
      setLog("找到 "+doc.meta.length+" 张表",summary,"ok");
      return;
    }
    if(mode==="变更单" && result.code===0) {
      const {summary,html,data}=JSON.parse(result.out);
      const rows=data.regions.slice(0,8).map(r=>"#"+r.index+" "+r.condition+"\n"+r.before+" → "+r.after+(r.kind==="reason"?"（仅依据变化）":""));
      if(data.regions.length>rows.length)rows.push("完整区域见变更单。");
      chooseTab("结果");
      setLog(data.ok?"变更单已生成":"限改未通过",[summary,...rows].join("\n\n"),data.ok?"ok":"fail");
      const extra=$("extra");
      click(extra,"保存变更单",()=>download("变更单.html",html,"text/html;charset=utf-8"),"primary");
      click(extra,"保存 JSON",()=>download("变更单.json",JSON.stringify(data,null,2)+"\n","application/json"));
      if(data.tests)click(extra,"保存测试",()=>download("变更样本.qm",data.tests));
      if(mobile.matches)$("readout").scrollIntoView({block:"nearest"});
      return;
    }
    show(result,mode,origin);
    if(mobile.matches&&!options.auto)$("readout").scrollIntoView({block:"nearest"});
  }
  const row=parent=>parent.appendChild(create("div","","row"));
  const control=(parent, caption, field, placeholder="", rows=0, id="")=>{
    const label=create("label",caption);
    const input=create(rows?"textarea":"input");
    if(rows)input.rows=rows;
    if(id)input.id=id;
    input.spellcheck=false;input.autocomplete="off";
    input.placeholder=placeholder;input.value=doc[field];
    input.addEventListener("input",()=>{doc[field]=input.value;inputChanged()});
    label.append(input); parent.append(label);return input;
  };
  const tool=(parent,label,mode,primary=false)=>click(parent,label,()=>run(mode),primary?"primary":"btn");
  function tablePicker(parent) {
    const line=row(parent);
    if(doc.meta?.length) {
      const label=create("label","判表"), select=create("select");
      for(const t of doc.meta)select.add(new Option(t.名,t.名));
      select.value=doc.table;
      select.onchange=()=>{
        doc.table=select.value;doc.goal=doc.meta.find(t=>t.名===doc.table).可得[0];doc.values="";inputChanged();chooseTab(tab);
      };
      label.append(select);line.append(label);
    } else control(line,"判表名","table","例如 运费");
    tool(line,"识别","判表");
  }
  function chooseTab(name) {
    tab=name;
    const tools=$("tools"), addText=text=>tools.append(create("p",text));
    for(const node of $("tabs").children){
      node.classList.toggle("active",node.textContent===tab);
      node.setAttribute("aria-pressed",node.textContent===tab);
    }
    $("challenge").hidden=tab!=="结果";
    if(tab!=="结果")$("explain").hidden=true;
    tools.replaceChildren();tools.hidden=tab==="结果";
    if(tab==="结果")return;
    if(tab==="输入"){
      addText("每次运行都从头读取。输入只保留在当前页面。");
      control(tools,"运行参数 · 用空格分隔","argv",'例如 甲 "北 京"');
      control(tools,"标准输入","input","程序调用 输入行 或 标准输入 时读取",3);
      const r=row(tools);tool(r,"带入并运行","运行",true);
      click(r,"清空",()=>{doc.input=doc.argv="";inputChanged();chooseTab(tab)});
    } else if(tab==="判表") {
      tablePicker(tools);
      const r=row(tools), t=doc.meta?.find(t=>t.名===doc.table);
      control(r,t?t.参数.join(" · "):"参数 · 空格分隔","values","会员 50元");
      control(r,"目标结果","goal","0元");
      const box=document.createElement("details"),summary=create("summary","求变时固定某些参数");
      box.append(summary);control(box,"参数名 · 空格分隔","fixed","身份");tools.append(box);
      const b=row(tools);
      for(const op of ["试判","反推","求变","趋势","生成测试"])tool(b,op,op,op==="试判");
    } else if(tab==="守约"){
      addText("用独立的 .qmc 核对规则。「严守」还会查每个输入是否都有约定。");
      control(tools,"人工约定","agreement","约定 运费（会员，满 50元） == 0元",4,"aux");
      const r=row(tools);tool(r,"守约","守约",true);tool(r,"严守","严守");
      click(r,"载入约定",()=>openFile(".qmc,.txt",s=>{doc.agreement=s;inputChanged();chooseTab(tab)}));
      click(r,"保存约定",()=>download("独立约定.qmc",doc.agreement));
    } else if(tab==="对照"){
      tablePicker(tools);
      control(tools,"原稿 · 与编辑器里的新稿对照","base","粘贴修改前的源码",3,"aux");
      control(tools,"明细 CSV · 首列为记录编号","csv","编号,身份,金额",2);
      const r=row(tools);tool(r,"对照","对照",true);tool(r,"影响","影响");
      click(r,"读原稿",()=>openFile(".qm,.txt",s=>{doc.base=s;inputChanged();chooseTab(tab)}));
      click(r,"读明细",()=>openFile(".csv,.txt",s=>{doc.csv=s;inputChanged();chooseTab(tab)}));
      click(r,"设为原稿",()=>{if(confirm("把编辑器内的源码设为新的对照原稿？")){doc.base=code.value;inputChanged();chooseTab(tab)}});
      control(tools,"限改 · 只允许这些输入改成约定的新值（可选）","approval","约定 借期（教师，普通书） == 60天 因 “教学备课”",2);
      const controls=row(tools);
      const label=create("label","","withSpec"), checkbox=create("input");
      checkbox.type="checkbox";checkbox.checked=!!doc.withSpec;
      checkbox.onchange=()=>{doc.withSpec=checkbox.checked;inputChanged()};
      label.append(checkbox,document.createTextNode("同时严守人工约定"));controls.append(label);
      tool(controls,"生成变更单","变更单",true);
      addText("变更单含变化区域和复测代码。有明细时，还会写入受影响记录的编号。");
    } else if(tab==="助写"){
      addText("先在「守约」里保留人工约定。这里仅生成可复制的提示词，不会联系外部模型。");
      control(tools,"业务需求","request","写清楚单位、条件、边界和结果。",3);
      const r=row(tools);tool(r,"生成提示词","助写",true);
      click(r,"载入候选",()=>openFile(".qm,.txt",s=>{if(confirm("用候选稿替换当前编辑内容？人工约定和对照原稿保留。")){replaceCode(s);run("审稿")}}));
      tool(r,"审稿","审稿");
      addText("审稿只接受单位、常量、枚举和规则声明，核对全部约定，不运行候选稿。");
    }
    if(busy) tools.querySelectorAll("button").forEach(b=>b.disabled=true);
  }
  for(const name of ["结果","输入","判表","守约","对照","助写"])click($("tabs"),name,()=>chooseTab(name),"");
  function tryPatch(pairs,mode="运行",to="结果"){
    if(busy||!ready){tip("请稍后再试");return}
    let next=code.value;
    for(const [pattern,to] of pairs) {
      if(!pattern.test(next)){tip("这一段已经改过，请手动修改或还原练习。");return}
      next=next.replace(pattern,to);
    }
    if(next!==code.value){replaceCode(next);code.setSelectionRange(0,0);code.scrollLeft=code.scrollTop=0}
    chooseTab(to);run(mode);
  }
  function updateTry() {
    const box=$("try");
    if(!ex||ex.id!=="borrow")return;
    for (const node of box.querySelectorAll("[data-count]")) {
      const selected=code.value.includes("借出（10册，"+node.dataset.count+"册））") && code.value.includes("返回 库存 - 借阅");
      node.classList.toggle("selected",selected);
      node.setAttribute("aria-pressed",String(selected));
    }
  }
  function challenge(){
    $("task").textContent=ex.task;$("tip").textContent=ex.tip||"";
    const box=$("try");box.replaceChildren();
    const act=(name,doit)=>click(box,name,doit);
    const op=(name,mode,to="结果")=>act(name,()=>{chooseTab(to);run(mode)});
    if(ex.id==="borrow"){
      const borrow=(n,sign)=>tryPatch([
        [/输出（借出（10册，\d+册））/,"输出（借出（10册，"+n+"册））"],
        [/返回 库存 [+-] 借阅/,"返回 库存 "+sign+" 借阅"]
      ]);
      for(const n of [3,10,11])act("借 "+n+" 册",()=>borrow(n,"-")).dataset.count=n;
      act("把减号改成加号",()=>borrow(3,"+"));
      op("查看证明","证明");updateTry();return;
    }
    if(ex.id==="freight"){
      op("反推免邮","反推","判表");
      act("调高门槛 1 元",()=>tryPatch([
        [/0元 至 (49|50)元 则/,"0元 至 50元 则"],[/会员，满 (50|51)元 则/,"会员，满 51元 则"],[/会员满 (50|51) 元免邮/,"会员满 51 元免邮"]
      ],"影响","对照"));
      op("核对约定","严守","守约");
    }else if(ex.id==="approval"){
      op("核对只改教师","变更单","对照");
      act("再改学生借期",()=>tryPatch([[/学生，普通书 则 30天/,"学生，普通书 则 31天"]],"变更单","对照"));
    }else if(ex.id==="rollback"){
      op("运行两张单","运行");op("验证库存","测试");
    }else if(ex.id==="price"){
      op("查看趋势","趋势","判表");op("核对约定","严守","守约");
    }else if(ex.id==="input"){
      act("换个名字",()=>{chooseTab("输入");$("tools").querySelector("textarea").select()});
    }else if(ex.id==="units"){
      act("换错单位",()=>tryPatch([[/125米，10秒/,"125米，10米"]],"检查"));
    }else if(ex.id==="day"){
      act("改成 2027 年",()=>tryPatch([[/交付日 = 2028/,"交付日 = 2027"]],"检查"));
    }else if(ex.id==="change"){
      act("多找 1 元",()=>tryPatch([[/返回 付款 - 应付\n/,"返回 付款 - 应付 + 1元\n"]],"测试"));
    }else if(ex.id==="discount"){
      act("改成严格大于",()=>tryPatch([[/原价 ≥ 100元/,"原价 > 100元"]],"测试"));
    }else if(ex.id==="proof"){
      op("查看证明","证明");
      act("乘数改为 3",()=>tryPatch([[/件数 × 2/,"件数 × 3"]],"体检"));
    }
    if(ex.blank)op("查看证明","证明");
    op("体检","体检");
    if(box.children.length<3)op("运行测试","测试");
  }
  const drafts={id:"draft",name:"自由试写",file:"草稿.qm",title:"自由试写",desc:"在这里打开或编辑一份独立的契墨程序。",task:"按 Ctrl + Enter 运行，按 F7 执行测试。请及时将源码保存到本地。",code:"",blank:true};
  function blankDocument(item){
    return {version:0,code:item.code,saved:item.code,file:item.file,input:item.input||"",argv:"",base:item.base||item.code,approval:item.approval||"",request:item.request||"",agreement:item.agreement||"",csv:item.csv||"",table:item.table||"",values:item.args?.join(" ")||"",goal:item.goal||"",fixed:""};
  }
  function select(id,auto=true){
    const current=samples.find(it=>it.id===id)|| (id==="draft"?drafts:samples[0]);
    if(ex===current && doc)return;
    if(busy){detach();boot()}
    ex=current;
    if(!state.has(ex.id))state.set(ex.id,blankDocument(ex));
    doc=state.get(ex.id);
    $("file").textContent=doc.file;
    $("title").textContent=ex.title;
    $("lesson").textContent=ex.desc;
    document.title=ex.name+" · 契墨研习台";
    $("selectLesson").value=ex.id;
    for(const b of $("lessons").querySelectorAll("button")) {
      b.classList.toggle("active",b.dataset.id===ex.id);
      if(b.dataset.id===ex.id)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");
    }
    code.value=doc.code;code.setSelectionRange(0,0);code.scrollTop=code.scrollLeft=0;
    marked=0;paintCode();chooseTab("结果");challenge();
    if(ready){
      setLog("就绪","点击运行，或按 Ctrl + Enter。");
      // 只自动运行随页发布的原始练习。导入或修改过的代码必须由用户明确运行。
      if(auto && !ex.blank && doc.code===ex.code && doc.input===(ex.input||"") && !doc.argv) run("运行",{auto:true});
    }else setLog("正在准备编译器","正在加载内置编译器…");
  }
  function goto(id){
    if(location.hash!=="#"+id) {try{history.replaceState(null,"","#"+id)}catch{location.hash=id}}
    select(id);
  }
  [...samples,drafts].forEach((item,i)=>{
    const list=$("lessons");
    if(i===6)list.append(create("div","进阶","group"));
    const b=click(list,"",()=>goto(item.id),"");
    const number=i+1;
    b.dataset.id=item.id;
    b.append(create("small",item.blank?"＋":String(number).padStart(2,"0")),document.createTextNode(item.name));
    $("selectLesson").add(new Option(item.name,item.id));
  });
  $("selectLesson").onchange=()=>goto($("selectLesson").value);
  window.addEventListener("hashchange",()=>select(location.hash.slice(1)));
  $("blank").onclick=()=>goto("draft");
  $("open").onclick=()=>openFile(".qm,.txt", (s,name)=>{
    const prev=state.get("draft");
    if(prev && prev.saved!==prev.code && !confirm("自由试写还有未保存的修改，仍要覆盖这份草稿？"))return;
    state.set("draft",{...blankDocument(drafts),file:name.replace(/\.(txt|qm)$/i,"")+".qm",code:s,saved:s,base:s});
    if(ex===drafts)ex=null;
    goto("draft");setLog("已打开文件","检查源码后再运行。");
  });
  $("save").onclick=()=>{
    download(doc.file,code.value);doc.saved=doc.code;$("dirty").textContent="";
    tip("已请求下载 "+doc.file);
  };
  $("copy").onclick=()=>copy(code.value);
  $("copylog").onclick=()=>copy($("log").textContent);
  $("reset").onclick=()=>{
    if(!confirm(ex.blank?"清空自由草稿和输入？":"还原本练习的源码、约定和输入？其他练习不受影响。"))return;
    const id=ex.id; state.delete(id); ex=null;select(id);
  };
  for(const [id,mode] of [["test","测试"],["run","运行"],["check","检查"],["format","格式"],["wasm","下载模块"]])
    $(id).onclick=()=>run(mode,{main:true});
  $("offline").onclick=()=>download("契墨研习台.html",cleanPage,"text/html;charset=utf-8");
  $("theme").onclick=()=>document.documentElement.classList.toggle("dark");
  window.addEventListener("keydown",e=>{
    if(e.isComposing||composing||$("modal").open)return;
    const ctrl=e.metaKey||e.ctrlKey;
    if(e.key==="Escape"&&busy){$("stop").click();return}
    if(e.key==="F1"){e.preventDefault();reference();return}
    if(e.key==="F7"||(ctrl&&e.key==="Enter")) {
      e.preventDefault();if(!busy)run(e.key==="F7"?"测试":e.shiftKey?"检查":"运行",{main:true});
    }else if(ctrl&&e.key.toLowerCase()==="s"){e.preventDefault();$("save").click()}
  });
  window.addEventListener("beforeunload",e=>{
    if([...state.values()].some(s=>s.saved!==s.code)){e.preventDefault();e.returnValue=""}
  });
  function modal(title) {
    $("modalTitle").textContent=title;
    $("content").replaceChildren();
    $("modal").showModal();$("modal").scrollTop=0;
    return $("content");
  }
  $("terms").onclick=()=>{
    const box=modal("契墨 Qimo · 版权与许可");
    box.append(create("pre",$("license").content.textContent,"terms"));
  };
  $("close").onclick=()=>$("modal").close();
  $("modal").addEventListener("click",e=>{
    if(e.target===$("modal")){
      const r=e.target.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
    }
  });
  async function reference(key="") {
    const box=modal("研习台速查");
    if(!key) {
      box.append(create("h3","编辑和运行"),
        create("p","Ctrl + Enter 运行，Ctrl + Shift + Enter 检查，F7 测试，Esc 停止，Ctrl + S 下载源码。Tab 缩进，Shift + Tab 减少缩进。先按 Esc 再按 Tab 移出编辑器，F1 打开速查。切换练习会保留本页里的修改。关闭页面前请保存。"),
        create("h3","网页范围"),
        create("p","每次执行限 8 秒。单份草稿和标准输入各限 256 KiB，程序输出限 512 KiB。仅支持单文件，标准输入、输出与启动参数可用。纯映射按顺序计算。文件、窗口、数据库、时钟、网络、任务和多模块项目请下载桌面版。"),
        create("h3","核对规则"),
        create("p","先选「规则与反推」，在「判表」里输入参数或目标结果。用「守约」核对人工约定，用「对照」比较两个版本并生成离线变更单，勾选「同时严守人工约定」会核对新稿。「助写」只在本机准备提示词。"),
        create("hr"), create("h3","内置调用 · 含桌面专用功能"));
    }
    const query=create("input"), info=create("pre"), items=create("ul");
    query.placeholder="查用法，如 分摊、反推、E107";query.setAttribute("aria-label","查内置用法或错误编号");
    query.value=key;box.append(query,info,items);
    if(!ready || busy){info.textContent="等待本次执行结束后再打开速查。";return}
    if(!dict){
      const a=await exec("说明","",["内置","--json"]);
      if(a.code||a.aborted){info.textContent=a.err||"加载词条失败";return}
      const b=await exec("说明","",["--json"]);
      if(b.code||b.aborted){info.textContent=b.err||"加载错误说明失败";return}
      dict=[...JSON.parse(a.out),...JSON.parse(b.out).map(o=>[o.code,o.title,o.remedy].filter(Boolean).join("  "))];
    }
    function filter(){
      items.replaceChildren();
      const q=query.value.trim().toLowerCase();
      const results=dict.filter(line=>line.toLowerCase().includes(q));
      info.textContent=results.length?results.length+" 条用法与错误说明":"未找到，试试输入函数名或错误编号。";
      for(const line of results)items.append(create("li",line));
    }
    query.oninput=filter;filter();
    if(key)query.focus();
  }
  $("help").onclick=()=>reference();
  select(location.hash.slice(1),false);
  boot();
})();
