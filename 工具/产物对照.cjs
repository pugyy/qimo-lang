// 校验同一轮下载的五份制品，所有 JSON 只读，绝不启动其中的可执行文件。
'use strict'
const fs=require('node:fs'), assert=require('node:assert/strict')
const root=process.argv[2], size=Number(process.argv[3])
assert.ok(root && process.argv.length===4 && [4096,100000].includes(size),
    '用法 node 工具/产物对照.cjs 制品根目录 4096或100000')
const dirs=fs.readdirSync(root,{withFileTypes:true})
    .filter(d=>d.isDirectory()&&d.name.startsWith('qimo-')&&d.name!=='qimo-release')
    .map(d=>d.name).sort()
assert.equal(dirs.length,5)
const all=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/catalog.json')))
const proofs=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/ddc.json')))
assert.equal(proofs.filter(p=>p.secondPass).length,1)
for(const p of proofs)assert.deepEqual(p.seed,proofs[0].seed)
const cc=fs.readFileSync(root+'/qimo-native-windows-x64/qmcc.exe')
assert.equal(require('node:crypto').createHash('sha256').update(cc).digest('hex'),proofs[0].seed.qmcc)
console.log('五路种子和双重编译一致',proofs[0].seed)
for(const x of all){
  assert.equal(x.schema,'qimo/platform/2')
  assert.equal(x.ruleProof.seed,20261227)
  assert.equal(x.ruleProof.count,103788)
  assert.deepEqual(x.ruleProof,all[0].ruleProof)
  assert.equal(x.rows.filter(r=>r.stdoutSHA256&&r.stderrSHA256||r.failure==='E301').length,x.built)
}
const rows=x=>x.rows.map(r=>[r.source,r.entry,r.permissions,r.memoryBoxPermissionsOK,r.appContainerPermissionsOK,r.wasmSHA256||'E305',r.stdoutSHA256,r.stderrSHA256,r.failure])
for(const report of all.slice(1))assert.deepEqual(rows(report),rows(all[0]))
const sets=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/differential.json')))
const expectedTargets={
  'qimo-native-windows-x64':['QVM-1.1','windows-x64','WASI','BigInt'],
  'qimo-portable-windows-amd64':['WASI','BigInt'],
  'qimo-portable-linux-arm64':['linux-arm64','BigInt'],
  'qimo-portable-linux-amd64':['linux-x64','BigInt'],
  'qimo-portable-darwin-arm64':['macos-arm64','BigInt']
}
assert.deepEqual(dirs,Object.keys(expectedTargets).sort())
for(const [i,d] of sets.entries()){
  const dir=dirs[i]
  assert.equal(d.schema,'qimo/differential/1')
  assert.equal(d.count,size)
  assert.deepEqual(d.targets,expectedTargets[dir])
  assert.equal(d.seed,20261227)
  assert.equal(d.start,0)
  assert.equal(d.batch,256)
  if(dir==='qimo-native-windows-x64')assert.match(d.qvm,/^[0-9a-f]{64}$/)
  const tool=fs.readFileSync(root+'/'+dir+'/qimo'+(dir.includes('windows')?'.exe':''))
  assert.equal(d.tool,require('node:crypto').createHash('sha256').update(tool).digest('hex'))
  for(const k of ['sourceSHA256','resultSHA256']){
    assert.match(d[k],/^[0-9a-f]{64}$/)
    assert.equal(d[k],sets[0][k])
  }
}
console.log('QVM、Windows x64、WASI、两种 Linux、macOS ARM64 和独立参考值完全一致',size,sets[0].resultSHA256)
const readReports=name=>dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/'+name+'.json')))
const {expected:imprintDigests}=require('./刻印验收.cjs')
for(const [i,p] of readReports('imprint').entries()){
  assert.deepEqual(p,{schema:'qimo/imprint/1',tool:sets[i].tool,builds:9,rejections:8,digests:imprintDigests})
}
console.log('五路刻印的两张规则表与 Wasm、DLL、EXE 基线一致')
const graphs=readReports('ir')
for(const g of graphs){
  assert.equal(g.schema,'qimo/ir-check/1')
  assert.ok(g.entries>=all[0].rows.length && g.negative>=22 && g.merges>0)
  assert.match(g.sha256,/^[0-9a-f]{64}$/)
  assert.deepEqual(g,graphs[0])
}
console.log('五路生产控制流和 SSA 一致',graphs[0])
const values=readReports('value-flow')
for(const v of values){
  assert.equal(v.schema,'qimo/value-check/1')
  assert.equal(v.entries,all[0].rows.length)
  assert.ok(v.negative>=13 && v.samples>=5)
  for(const x of [v,v.compiler]){
    assert.match(x.sha256,/^[0-9a-f]{64}$/)
    assert.ok(x.stats.stackPhis>0 && x.stats.slotPhis>0 && x.stats.integerOps>0 && x.stats.directCalls>0)
  }
  assert.match(v.compiler.irSHA256,/^[0-9a-f]{64}$/)
  assert.ok(v.compiler.stats.functions>=400 && v.compiler.stats.instructions>=100000)
  assert.deepEqual(v,values[0])
}
console.log('五路目录及编译器工程的值流图一致',values[0].sha256,values[0].compiler.sha256)
const escapes=readReports('escape')
for(const r of escapes){
  assert.equal(r.schema,'qimo/escape-check/1')
  assert.match(r.sha256,/^[0-9a-f]{64}$/)
  assert.equal(r.catalog.entries,all[0].rows.length)
  for(const summary of [r.catalog,r.sample,r.tests]){
    assert.ok(summary.functions>0)
    assert.equal(summary.local+summary.mayEscape,summary.sites)
  }
  assert.ok(r.catalog.local>0 && r.catalog.mayEscape>0)
  assert.deepEqual(r,escapes[0])
}
console.log('五路目录及逃逸分析一致',escapes[0].catalog,escapes[0].sha256)
const contracts=readReports('static-proof')
for(const p of contracts){
  assert.equal(p.schema,'qimo/proof-check/1')
  assert.ok(p.cases>=70 && p.provenCases>0 && p.provenCases<p.cases)
  assert.ok(p.formulas>=284 && p.proven===p.valid && p.valid>0 && p.valid<p.formulas)
  assert.ok(p.inputs>=20070 && p.counterexamples>0 && p.counterexamples<p.inputs)
  for(const k of ['sourceSHA256','modelSHA256','resultSHA256'])assert.match(p[k],/^[0-9a-f]{64}$/)
  assert.deepEqual(p,contracts[0])
}
console.log('五路静态保证与有限域模型一致',contracts[0])
const generated=readReports('contracts')
for(const [i,p] of generated.entries()){
  assert.equal(p.schema,'qimo/contract-diff/1')
  assert.equal(p.count,size)
  assert.equal(p.start,0)
  assert.equal(p.seed,20261228)
  assert.equal(p.batch,96)
  assert.equal(p.domainSize,343)
  assert.equal(p.piped,Math.floor(size/13)*4+Math.min(4,size%13))
  assert.ok(p.branched>0 && p.branched<size && p.returns>=size && p.returns<=size*p.domainSize)
  assert.ok(p.proven>0 && p.proven<=p.valid && p.valid<size)
  assert.ok(p.overflow>0 && p.failed>0 && p.overflow+p.failed<=p.returns)
  for(const k of ['sourceSHA256','modelSHA256','resultSHA256'])assert.match(p[k],/^[0-9a-f]{64}$/)
  assert.deepEqual(p,{...generated[0],tool:sets[i].tool})
}
console.log('五路随机保证与独立整数模型一致',generated[0].count,generated[0].resultSHA256)
const reference=readReports('reference')
for(const [i,p] of reference.entries()){
  const native=dirs[i]==='qimo-native-windows-x64'
  const targets=native?['windows-x64','WASI']:[expectedTargets[dirs[i]][0]]
  assert.equal(p.schema,'qimo/reference/1')
  assert.equal(p.seed,20261228)
  assert.equal(p.entries,22)
  assert.equal(p.tests,3)
  assert.equal(p.count,size)
  assert.equal(p.generated,size)
  assert.deepEqual(p.aborts,{E301:4,E110:3})
  assert.ok(p.success>0 && p.direct>0 && p.propagated>0)
  assert.equal(p.success+p.direct+p.propagated,size)
  for(const k of ['sourceSHA256','resultSHA256']) assert.match(p[k],/^[0-9a-f]{64}$/)
  assert.deepEqual(p,{...reference[0],tool:sets[i].tool,checks:native?64:22,targets})
}
console.log('独立源码参照与五路契约执行一致',size,reference[0].resultSHA256)
const mixed=readReports('composition')
for(const [i,x] of mixed.entries()){
  assert.equal(x.schema,'qimo/composition/1')
  for(const k of ['count','batch','seed','start','tool','qvm','targets'])assert.deepEqual(x[k],sets[i][k])
  assert.equal(Object.keys(x.groups).length,16)
  for(const n of Object.values(x.groups))assert.equal(n,size/16)
  assert.equal(x.sharedCount,size*5/16)
  assert.equal(x.trapCount,13)
  assert.equal(x.sharedTrapCount,11)
  assert.equal(x.boundaryCount,233)
  assert.equal(x.sharedBoundaryCount,163)
  assert.equal(x.boundaryTrapCount,9)
  for(const k of ['sourceSHA256','resultSHA256','sharedSHA256','trapSHA256','boundarySHA256']){
    assert.match(x[k],/^[0-9a-f]{64}$/)
    assert.equal(x[k],mixed[0][k])
  }
  assert.deepEqual(x.groups,mixed[0].groups)
}
console.log('组合差分',size,'历史 QVM 共同语法',mixed[0].sharedCount,'固定边界',mixed[0].boundaryCount,'预期中止',mixed[0].trapCount)
const boxes=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/box.json')))
for(const r of boxes)assert.deepEqual(r,boxes[0])
console.log('可用目标文件区输出、任务次序和失败路径一致',boxes[0].calls)
const reviews=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/review.json')))
for(const r of reviews)assert.deepEqual(r,reviews[0])
console.log('五路声明、行为表和终端样本一致',reviews[0].examples)
const registries=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/registry.json')))
for(const r of registries)assert.deepEqual(r,registries[0])
assert.equal(registries[0].format,3)
assert.ok(registries[0].revision>0)
console.log('五路签名仓库、锁文件和复装逐项一致', registries[0].chosen.lockSHA256)
const native=dirs.map(d=>JSON.parse(fs.readFileSync(root+'/'+d+'/terminal.json')))
const platforms=['linux-x64','linux-arm64','macos-arm64']
for (const [i,report] of native.entries()) {
  const platform=dirs[i].includes('windows')?'win32-x64':expectedTargets[dirs[i]][0].replace('macos-', 'darwin-')
  assert.equal(report.here,platform)
  assert.deepEqual(report.targets,platforms)
  assert.equal(report.ran,platform==='win32-x64'?0:all[0].built)
  const {executed,...sample}=report.samples.controlFlow
  const actual=dirs[i]==='qimo-native-windows-x64'?'windows-x64':expectedTargets[dirs[i]][0]
  assert.deepEqual(executed,actual==='WASI'?['WASI']:['WASI',actual])
  for(const k of ['sourceSHA256','irSHA256','wasmSHA256','stdoutSHA256']) {
    assert.match(sample[k],/^[0-9a-f]{64}$/)
    assert.equal(sample[k],native[0].samples.controlFlow[k])
  }
  assert.deepEqual(Object.keys(sample.images).sort(),[...platforms].sort())
  for(const p of platforms)assert.match(sample.images[p],/^[0-9a-f]{64}$/)
  assert.deepEqual(sample.images,native[0].samples.controlFlow.images)
}
console.log('144 项分辨、闭包与双层循环的 IR、Wasm、原编和实机结果一致')
for (const target of platforms) {
  const reports=native.filter(x=>x.targets.includes(target))
  assert.equal(reports.length,5)
  // 每台主机都能生成三种映像，只有对应的系统和处理器能证明本机装载。
  const host=target.replace('macos-', 'darwin-')
  assert.equal(reports.filter(x=>x.here===host&&x.ran===all[0].built).length,1)
  const imgs=x=>x.rows.map(r=>[r.source,r.entry,r[target]])
  for(const x of reports){
    assert.equal(x.schema,'qimo/native/1')
    assert.deepEqual(imgs(x),imgs(reports[0]))
    assert.deepEqual(x.samples[target],reports[0].samples[target])
    assert.equal(x.rows.length,all[0].rows.length)
    assert.equal(x.rows.filter(r=>/^[a-f0-9]{64}$/.test(r[target])).length,all[0].built)
  }
  console.log(target,'五份原生映像逐项一致，系统直接执行',all[0].built,'项')
}
console.log('五份编译结果、标准流和预期失败一致',dirs,all[0].built,'个模块',all[0].excluded,'个平台限制')
