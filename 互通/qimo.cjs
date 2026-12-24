'use strict';
const path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function decide(source,table,rows,tool=path.join(root,process.platform==='win32'?'qimo.exe':'qimo')){
 const r=spawnSync(tool,['批量判定',source,table],{encoding:'utf8',input:JSON.stringify(rows),windowsHide:true,maxBuffer:16*1024*1024,timeout:30000});
 if(r.error)throw r.error;
 if(r.status!==0)throw new Error(r.stderr);
 return JSON.parse(r.stdout);
}
module.exports={decide};
if(require.main===module) console.log(decide(path.join(root,'示例/中文规则.qm'),'运费',[['会员','49元'],['会员','50元']]));
