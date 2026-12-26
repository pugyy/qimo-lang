'use strict'
// User-selected executables are always launched directly. Never interpret
// workspace settings, editor selections, file names or arguments as a shell.
const path = require('node:path')
const fs = require('node:fs')
const {execFile} = require('node:child_process')
const {promisify} = require('node:util')
const execute = promisify(execFile)

function findTool(configured, envPath=process.env.PATH || '') {
    const name = process.platform === 'win32' ? 'qimo.exe' : 'qimo'
    const folders = envPath.split(path.delimiter).filter(p=>path.isAbsolute(p))
    for (const file of configured ? [configured] : folders.map(dir=>path.join(dir,name))) {
        if (!path.isAbsolute(file) || /[\x00\r\n]/u.test(file)) continue
        if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(file) || !/\.exe$/i.test(file))) continue
        try {
            const real = fs.realpathSync.native(file)
            if (!fs.statSync(real).isFile()) continue
            fs.accessSync(real, fs.constants.X_OK)
            return real
        } catch {}
    }
    throw new Error('找不到编译器。请运行「契墨 · 选择编译器」，指定 qimo 的绝对路径。')
}

async function invoke(exe,args,signal) {
    try {
        const task = execute(exe,args,{
            cwd:path.dirname(exe), signal, windowsHide:true, shell:false,
            maxBuffer:8<<20, timeout:60000, encoding:'utf8'
        })
        task.child.stdin?.end()
        const {stdout}=await task
        return stdout.replace(/\r\n/g,'\n').trimEnd()
    } catch (e) {
        const detail = [e.stdout,e.stderr].filter(Boolean).join('\n').trim()
        if (e.name === 'AbortError') throw e
        if (e.killed) throw new Error('等待契墨超过 60 秒，已停止命令。')
        throw new Error(detail || e.message)
    }
}
async function inspect(exe) {
    const v = JSON.parse(await invoke(exe,['版本','--json']))
    if (!['qimo/version/1','qimo/portable/1'].includes(v.schema) ||
        !/^\d{8}$/.test(v.build||'') || v.build<'20261227') {
        throw new Error('请使用契墨 V1.0.0 构建 20261227 或兼容的新版本。')
    }
    return v
}
module.exports = {findTool, invoke, inspect}
