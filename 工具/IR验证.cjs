#!/usr/bin/env node
'use strict'
/*
 * qimo/ir/1 CFG + SSA verifier.
 * The verifier is deliberately independent from the compiler so it can gate
 * future QVM, x64 and Wasm lowerers with the same checked artifact.
 */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const ROOT = path.resolve(__dirname, '..')
const SAMPLE = path.join(__dirname, 'ir', '样例.json')
const fail = (message) => { throw new Error(message) }
const need = (condition, message) => { if (!condition) fail(message) }
const typeOf = (types, id, where) => {
  need(types.has(id), `${where} 使用未定义值 ${id}`)
  return types.get(id)
}

function verify(ir) {
  need(ir && ir.schema === 'qimo/ir/1', '需要 qimo/ir/1 IR')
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
        define(instruction.result, instruction.type, block.id, index)
      } else if (instruction.op === 'const' || instruction.op === 'add' || instruction.op === 'eq' || instruction.op === 'call') {
        define(instruction.result, instruction.type, block.id, index)
      } else fail(`块 ${block.id} 指令 ${index} 不受支持 ${instruction.op}`)
    }
  }

  // Dominators are the SSA visibility rule across edges.
  const all = new Set(blocks.keys())
  const dom = new Map([...blocks.keys()].map(id => [id, id === ir.entry ? new Set([id]) : new Set(all)]))
  let changed = true
  while (changed) {
    changed = false
    for (const id of blocks.keys()) {
      if (id === ir.entry) continue
      const preds = predecessors.get(id)
      const intersection = preds.size === 0 ? new Set() : [...preds].reduce((set, pred) => {
        return new Set([...set].filter(value => dom.get(pred).has(value)))
      }, new Set(all))
      intersection.add(id)
      const old = dom.get(id)
      if (old.size !== intersection.size || [...old].some(value => !intersection.has(value))) { dom.set(id, intersection); changed = true }
    }
  }
  const visible = (value, block, index = Infinity) => {
    const owner = defBlock.get(value)
    need(owner !== undefined, `块 ${block} 使用未定义值 ${value}`)
    if (owner === block) need(defIndex.get(value) < index, `块 ${block} 在定义前使用 ${value}`)
    else need(dom.get(block).has(owner), `值 ${value} 未支配使用块 ${block}`)
    return defs.get(value)
  }
  for (const block of blocks.values()) {
    for (const [index, instruction] of block.instructions.entries()) {
      const where = `块 ${block.id} 指令 ${index}`
      if (instruction.op === 'const') {
        need(instruction.value !== undefined, `${where} const 缺少 value`)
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
        need(Array.isArray(instruction.args), `${where} call args 必须是列表`)
        for (const arg of instruction.args) visible(arg, block.id, index)
      }
    }
    const term = block.terminator
    if (term.op === 'branch') need(visible(term.condition, block.id, block.instructions.length) === '布尔', `块 ${block.id} branch 条件必须是布尔`)
    if (term.op === 'return' && term.value !== undefined) visible(term.value, block.id, block.instructions.length)
  }
  const seen = new Set([ir.entry]); const queue = [ir.entry]
  while (queue.length) for (const target of successors.get(queue.shift())) if (!seen.has(target)) { seen.add(target); queue.push(target) }
  need(seen.size === blocks.size, `存在不可达基本块 ${[...blocks.keys()].find(id => !seen.has(id))}`)
  return {schema: ir.schema, name: ir.name || '', blocks: blocks.size, instructions: [...blocks.values()].reduce((n, b) => n + b.instructions.length, 0), edges: [...successors.values()].reduce((n, s) => n + s.size, 0), values: defs.size}
}

function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
function main(argv) {
  const file = argv.find(value => !value.startsWith('--')) || SAMPLE
  const report = verify(read(path.resolve(file)))
  if (argv.includes('--json')) console.log(JSON.stringify(report))
  else console.log(`IR 验证通过 ${report.schema} ${report.name} · ${report.blocks} blocks · ${report.instructions} instructions · ${report.values} SSA values`)
}
if (require.main === module) {
  try { main(process.argv.slice(2)) }
  catch (error) { console.error(`IR 验证失败 ${error.message}`); process.exitCode = 1 }
}
module.exports = {verify}
