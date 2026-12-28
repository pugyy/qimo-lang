// 独立读写本套件用到的单卷 ZIP32 子集。所有内容只在内存中处理。
// https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT §4.3.7 至 §4.3.16
'use strict'
const assert = require('node:assert/strict')
const {crc32, deflateRawSync, inflateRawSync} = require('node:zlib')

function zip(entries, mode) {
    const records = [], directory = []
    let offset = 0
    for (const [i, [name, data]] of entries.entries()) {
        const key = Buffer.from(name)
        const descriptor = mode === 'stream'
        const method = mode === 'store' || (mode === 'mix' && i % 2 === 0) ? 0 : 8
        const body = method === 8 ? deflateRawSync(data) : data
        const flags = descriptor ? 0x808 : 0x800
        const crc = crc32(data)
        const h = Buffer.alloc(30)
        h.writeUInt32LE(0x04034b50)
        h.writeUInt16LE(20, 4)
        h.writeUInt16LE(flags, 6)
        h.writeUInt16LE(method, 8)
        h.writeUInt16LE(0x21, 12)
        if (!descriptor) {
            h.writeUInt32LE(crc, 14)
            h.writeUInt32LE(body.length, 18)
            h.writeUInt32LE(data.length, 22)
        }
        h.writeUInt16LE(key.length, 26)
        const d = Buffer.alloc(46)
        d.writeUInt32LE(0x02014b50)
        d.writeUInt16LE(20, 4)
        d.writeUInt16LE(20, 6)
        d.writeUInt16LE(flags, 8)
        d.writeUInt16LE(method, 10)
        d.writeUInt16LE(0x21, 14)
        d.writeUInt32LE(crc, 16)
        d.writeUInt32LE(body.length, 20)
        d.writeUInt32LE(data.length, 24)
        d.writeUInt16LE(key.length, 28)
        d.writeUInt32LE(offset, 42)
        records.push(h, key, body)
        directory.push(d, key)
        offset += h.length + key.length + body.length
        if (descriptor) {
            const tail = Buffer.alloc(16)
            tail.writeUInt32LE(0x08074b50)
            tail.writeUInt32LE(crc, 4)
            tail.writeUInt32LE(body.length, 8)
            tail.writeUInt32LE(data.length, 12)
            records.push(tail)
            offset += tail.length
        }
    }
    const central = Buffer.concat(directory)
    const end = Buffer.alloc(22)
    const comment = Buffer.from(mode === 'mix' ? 'round-trip' : '')
    end.writeUInt32LE(0x06054b50)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(central.length, 12)
    end.writeUInt32LE(offset, 16)
    end.writeUInt16LE(comment.length, 20)
    return Buffer.concat([...records, central, end, comment])
}

// 验证契墨输出的固定顺序、UTF-8 文件名和无注释归档。逐个解开原始 DEFLATE 数据流，
// 记录中的长度、CRC 和下一个偏移都必须与实际内容一致。
function checkZip(hex, entries) {
    assert.match(hex, /^(?:[0-9A-F]{2})+$/)
    const file = Buffer.from(hex, 'hex')
    const end = file.length - 22
    assert(end >= 0)
    const u16 = p => file.readUInt16LE(p)
    const u32 = p => file.readUInt32LE(p)
    assert.equal(u32(end), 0x06054b50)
    assert.equal(u32(end + 4), 0)
    assert.equal(u16(end + 8), entries.length)
    assert.equal(u16(end + 10), entries.length)
    assert.equal(u16(end + 20), 0)
    const start = u32(end + 16)
    assert.equal(start + u32(end + 12), end)
    let local = 0, central = start
    for (const [name, data] of entries) {
        const key = Buffer.from(name)
        assert.equal(u32(local), 0x04034b50)
        assert.equal(u32(central), 0x02014b50)
        assert.equal(u32(central + 42), local)
        assert.equal(u16(central + 34), 0)
        assert.equal(u16(local + 6), 0x800)
        assert.equal(u16(local + 8), 8)
        assert.equal(u16(local + 26), key.length)
        assert.deepEqual(file.subarray(local + 4, local + 28), file.subarray(central + 6, central + 30))
        assert.deepEqual(file.subarray(local + 30, local + 30 + key.length), key)
        assert.deepEqual(file.subarray(central + 46, central + 46 + key.length), key)
        // 工作簿按 XML 的结构和值检查部件，常规归档仍逐字节比较。
        const inspect = typeof data === 'function'
        const uncompressed = u32(local + 22)
        if (inspect) assert(uncompressed <= 1 << 20, '本组工作簿部件应小于 1 MiB')
        else assert.equal(uncompressed, data.length)
        const from = local + 30 + key.length + u16(local + 28)
        const size = u32(local + 18)
        assert(from + size <= start)
        const {buffer, engine} = inflateRawSync(file.subarray(from, from + size), {
            info:true, maxOutputLength:Math.max(1, uncompressed)
        })
        assert.equal(engine.bytesWritten, size)
        assert.equal(buffer.length, uncompressed)
        assert.equal(u32(local + 14), crc32(buffer))
        if (inspect) data(buffer)
        else assert.deepEqual(buffer, data)
        local = from + size
        central += 46 + key.length + u16(central + 30) + u16(central + 32)
    }
    assert.equal(local, start)
    assert.equal(central, end)
}

module.exports = {zip, checkZip}
