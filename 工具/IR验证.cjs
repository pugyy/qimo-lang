#!/usr/bin/env node
'use strict'
/*
 * qimo/ir/1 teaching graphs and qimo/ir/2 compiler output.
 * The verifier does not load the compiler or execute input programs.
 */
const fs = require('node:fs')
const path = require('node:path')
const compilerIR = require('./ir/编译检查.cjs')
const SAMPLE = path.join(__dirname, 'ir', '样例.json')
const fail = (message) => { throw new Error(message) }
const need = (condition, message) => { if (!condition) fail(message) }
function verify(ir) {
  if (ir?.schema === 'qimo/ir/2') return compilerIR.verify(ir)
  need(ir && ir.schema === 'qimo/ir/1', '需要 qimo/ir/1 或 qimo/ir/2')
  need(typeof ir.entry === 'string' && Array.isArray(ir.blocks), 'IR 需要 entry 和 blocks')
  need(ir.blocks.length > 0 && ir.blocks.length <= 65536, '基本块数量超限')
  const blocks = new Map()
  for (const [index, block] of ir.blocks.entries()) {
    need(block && typeof block.id === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(block.id), `块 ${index} 的 id 无效`)
    need(!blocks.has(block.id), `基本块重复 ${block.id}`)
    need(Array.isArray(block.instructions) && block.instructions.length <= 1048576, `块 ${block.id} 指令列表无效`)
    need(block.terminator && typeof block.terminator.op === 'string', `块 ${block.id} 缺少终结指令`)
    blocks.set(block.id, block)
  }
  need(blocks.has(ir.entry), `入口块不存在 ${ir.entry}`)

  const successors = new Map()
  const addTarget = (from, target) => {
    need(typeof target === 'string' && blocks.has(target), `块 ${from} 跳转到不存在的块 ${target}`)
    successors.get(from).add(target)
  }
  for (const block of blocks.values()) {
    const next = new Set()
    successors.set(block.id, next)
    const term = block.terminator
    if (term.op === 'jump') addTarget(block.id, term.target)
    else if (term.op === 'branch') {
      addTarget(block.id, term.then)
      addTarget(block.id, term.else)
      need(term.then !== term.else, `块 ${block.id} 的 branch 两个目标相同`)
    } else if (term.op === 'return') {
      need(term.target === undefined, `return 不能带 target`)
    } else fail(`块 ${block.id} 的终结指令不受支持 ${term.op}`)
  }
  const predecessors = new Map([...blocks.keys()].map(id => [id, new Set()]))
  for (const [from, targets] of successors) for (const to of targets) predecessors.get(to).add(from)

  const defs = new Map()
  const defBlock = new Map()
  const defIndex = new Map()
  const define = (id, type, block, index) => {
    need(typeof id === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(id), `值 id 无效 ${id}`)
    need(typeof type === 'string' && type.length > 0 && type.length <= 64, `值 ${id} 类型无效`)
    need(!defs.has(id), `SSA 值重复定义 ${id}`)
    defs.set(id, type); defBlock.set(id, block); defIndex.set(id, index)
  }
  for (const block of blocks.values()) {
    for (const [index, instruction] of block.instructions.entries()) {
      need(instruction && typeof instruction.op === 'string', `块 ${block.id} 指令 ${index} 无 op`)
      if (instruction.op === 'phi') {
        need(!index || block.instructions[index-1].op === 'phi', 'phi 必须位于基本块首部')
        define(instruction.result, instruction.type, block.id, index)
      } else if (instruction.op === 'const' || instruction.op === 'add' || instruction.op === 'eq' || instruction.op === 'call') {
        define(instruction.result, instruction.type, block.id, index)
      } else fail(`块 ${block.id} 指令 ${index} 不受支持 ${instruction.op}`)
    }
  }

  // Build the immediate dominator tree in reverse postorder. Never materialise
  // one full set of dominators per block, even for a long chain of jumps.
  need(predecessors.get(ir.entry).size === 0, '入口不能有前驱')
  const seen = new Set([ir.entry]), post = []
  const walk = [[ir.entry, successors.get(ir.entry).values()]]
  while (walk.length) {
    const [b, iter] = walk.at(-1)
    const item = iter.next()
    if (item.done) { post.push(b); walk.pop() }
    else if (!seen.has(item.value)) {
      seen.add(item.value)
      walk.push([item.value, successors.get(item.value).values()])
    }
  }
  need(seen.size === blocks.size, '存在不可达基本块')
  const order = post.reverse()
  const rank = new Map(order.map((id,i) => [id,i]))
  const idom = new Map([[ir.entry,ir.entry]])
  const meet = (a,b) => {
    while (a !== b) {
      if (rank.get(a) > rank.get(b)) a = idom.get(a)
      else b = idom.get(b)
    }
    return a
  }
  let changed = true
  while (changed) {
    changed = false
    for (let i=1;i<order.length;i++) {
      const b = order[i]
      let parent
      for (const p of predecessors.get(b)) if (idom.has(p))
        parent = parent === undefined ? p : meet(parent,p)
      if (idom.get(b) !== parent) { idom.set(b,parent); changed = true }
    }
  }
  const children = new Map(order.map(b => [b,[]]))
  for (const b of order) if (b !== ir.entry) children.get(idom.get(b)).push(b)
  const first = new Map(), last = new Map()
  walk.push(ir.entry)
  while (walk.length) {
    const b = walk.at(-1)
    if (first.has(b)) { last.set(b,first.size); walk.pop(); continue }
    first.set(b,first.size)
    for (const child of children.get(b)) walk.push(child)
  }
  const visible = (value, block, index = Infinity) => {
    const owner = defBlock.get(value)
    need(owner !== undefined, `块 ${block} 使用未定义值 ${value}`)
    if (owner === block) need(defIndex.get(value) < index, `块 ${block} 在定义前使用 ${value}`)
    else need(first.get(owner) <= first.get(block) && first.get(block) < last.get(owner), `值 ${value} 未支配使用块 ${block}`)
    return defs.get(value)
  }
  for (const block of blocks.values()) {
    for (const [index, instruction] of block.instructions.entries()) {
      const where = `块 ${block.id} 指令 ${index}`
      if (instruction.op === 'const') {
        const {type, value} = instruction
        need((type === '整数' && Number.isSafeInteger(value)) || (type === '布尔' && typeof value === 'boolean') ||
          (type === '文本' && typeof value === 'string') || (type === '小数' && Number.isFinite(value)),
          where + ' const 的值和类型不符')
      } else if (instruction.op === 'add') {
        need(instruction.type === '整数', `${where} add 结果必须是整数`)
        need(visible(instruction.left, block.id, index) === '整数', `${where} left 必须是整数`)
        need(visible(instruction.right, block.id, index) === '整数', `${where} right 必须是整数`)
      } else if (instruction.op === 'eq') {
        need(instruction.type === '布尔', `${where} eq 结果必须是布尔`)
        need(visible(instruction.left, block.id, index) === visible(instruction.right, block.id, index), `${where} eq 两个操作数类型不同`)
      } else if (instruction.op === 'phi') {
        const incoming = instruction.incoming
        need(Array.isArray(incoming) && incoming.length === predecessors.get(block.id).size && incoming.length > 0, `${where} phi 必须覆盖每个前驱`)
        const seen = new Set()
        for (const edge of incoming) {
          need(edge && typeof edge.block === 'string' && !seen.has(edge.block), `${where} phi 前驱重复或无效`)
          need(predecessors.get(block.id).has(edge.block), `${where} phi 前驱不在 CFG 中`)
          seen.add(edge.block)
          need(visible(edge.value, edge.block, Infinity) === instruction.type, `${where} phi 输入类型不一致`)
        }
      } else if (instruction.op === 'call') {
        need(typeof instruction.callee === 'string' && instruction.callee && Array.isArray(instruction.args), `${where} call args 必须是列表`)
        for (const arg of instruction.args) visible(arg, block.id, index)
      }
    }
    const term = block.terminator
    if (term.op === 'branch') need(visible(term.condition, block.id, block.instructions.length) === '布尔', `块 ${block.id} branch 条件必须是布尔`)
    if (term.op === 'return' && term.value !== undefined) visible(term.value, block.id, block.instructions.length)
  }
  return {schema: ir.schema, name: ir.name || '', blocks: blocks.size, instructions: [...blocks.values()].reduce((n, b) => n + b.instructions.length, 0), edges: [...successors.values()].reduce((n, s) => n + s.size, 0), values: defs.size}
}

function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
function main(argv) {
  const names = argv.filter(value => value !== '--json')
  need(names.length <= 1 && !names[0]?.startsWith('--'), '用法 node 工具/IR验证.cjs [中间码.json] [--json]')
  const file = names[0] || SAMPLE
  const report = verify(read(path.resolve(file)))
  if (argv.includes('--json')) console.log(JSON.stringify(report))
  else console.log(`IR 验证通过 ${report.schema} ${report.name} · ${report.blocks} blocks · ${report.instructions} instructions · ${report.values} SSA values`)
}
if (require.main === module) {
  try { main(process.argv.slice(2)) }
  catch (error) { console.error(`IR 验证失败 ${error.message}`); process.exitCode = 1 }
}
module.exports = {verify}
