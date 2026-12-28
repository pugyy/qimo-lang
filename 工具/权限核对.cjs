'use strict'
// 直接由独立前端求值签名及权限函数。新内置项的声明和实际权限位必须一起变更。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {lower} = require('./ddc/lower.cjs')
const {host,helpers} = require('./ddc/host.cjs')
const read = n=>fs.readFileSync(path.join(__dirname,'..','内核',n),'utf8')
const files = ['权限.qm','标准库.qm']
const {source}=lower(n=>n==='编译器.qm'?files.map(x=>'引入 “'+x+'”').join('\n'):read(n))
const F=host(new Map(),[],null)
new Function('F','H',source)(F,helpers)
const index = new Map()
const names=Array.from(read('标准库.qm').split('操作 标准调用（')[0].matchAll(/名 == “([^”]+)”/gu),m=>m[1])
for(const name of names){
    const pub=F.标准签名(name),internal=F.工具签名(name)
    assert.ok(!!pub !== !!internal,name)
    const fields=(pub||internal).split(';')
    assert.equal(fields.length,4,name)
    const [op,claim]=fields
    assert.match(op,/^[1-9]\d*$/,name)
    if(index.has(op))assert.equal(index.get(op),claim,'共享实现须有相同权限 '+name)
    index.set(op,claim)
    const bits=F.号权(9000000n+BigInt(op))
    const labels=['文件','终端','窗口','数据库','网络','时钟','删除','进程','密码服务']
    const want=labels.filter((_,i)=>bits&(1n<<BigInt(i))).join('、')
    assert.ok(bits>=0n && bits<512n, name)
    assert.equal(['-','操作'].includes(claim)?'':claim,want,op+' '+name)
}
assert.ok(index.size>=150)
console.log('通过  标准库与工具的权限逐项一致',names.length,'项',index.size,'个实现')
