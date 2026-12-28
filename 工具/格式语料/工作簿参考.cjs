// ECMA-376 的 SpreadsheetML 和 OPC。只生成给定值的小型工作簿，所有部件都在内存中。
// https://learn.microsoft.com/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document
// https://learn.microsoft.com/office/open-xml/spreadsheet/working-with-the-shared-string-table
'use strict'
const assert = require('node:assert/strict')
const {zip, checkZip} = require('./压卷参考.cjs')
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const opc = 'http://schemas.openxmlformats.org/package/2006/'
const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const encode = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('\r','&#13;')
const col = n => n > 0 ? col(Math.floor((n-1)/26)) + String.fromCharCode(65 + (n-1)%26) : ''
const row = (n, cells) => `<row r="${n}">${cells}</row>`
const value = (ref, type, v) => `<c r="${ref}" t="${type}"><v>${v}</v></c>`
const inline = (ref, s) => `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${encode(s)}</t></is></c>`
const worksheet = rows => `<worksheet xmlns="${main}"><sheetData>${rows}</sheetData></worksheet>`
const relation = (id, type, target, targetMode) => {
    const mode = targetMode === undefined ? '' : ` TargetMode="${targetMode}"`
    return `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"${mode}/>`
}
const rels = items => `<Relationships xmlns="${opc}relationships">${items}</Relationships>`
const content = (name, type) => `<Override PartName="/${name}" ContentType="${xlsx}${type}+xml"/>`

// 按工作簿中的表顺序取第一张，不能把部件的文件名、ZIP 顺序或关系顺序当作表顺序。
function book(rows, options = {}) {
    const {mode='deflate', shared, extra, absolute, change} = options
    let sheets = '<sheet name="一月表" sheetId="7" r:id="rValues"/>'
    const target = absolute ? '/xl/worksheets/data.xml' : 'worksheets/data.xml'
    let links = relation('rValues', 'worksheet', target, options.targetMode)
    let types = content('xl/workbook.xml','sheet.main') + content('xl/worksheets/data.xml','worksheet')
    const parts = {}
    if (extra) {
        sheets += '<sheet name="次表" sheetId="1" r:id="rOther"/>'
        links = relation('rOther','worksheet','worksheets/sheet1.xml') + links
        parts['xl/worksheets/sheet1.xml'] = worksheet(row(1,inline('A1','第二张')))
        types += content('xl/worksheets/sheet1.xml','worksheet')
    }
    if (shared) {
        parts['xl/sharedStrings.xml'] = `<sst xmlns="${main}">${shared}</sst>`
        types += content('xl/sharedStrings.xml','sharedStrings')
        links += relation('rStrings','sharedStrings','sharedStrings.xml')
    }
    parts['[Content_Types].xml'] = `<Types xmlns="${opc}content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Default Extension="xml" ContentType="application/xml"/>${types}</Types>`
    parts['_rels/.rels'] = rels(relation('rBook','officeDocument','xl/workbook.xml'))
    parts['xl/workbook.xml'] = `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${sheets}</sheets></workbook>`
    parts['xl/_rels/workbook.xml.rels'] = rels(links)
    parts['xl/worksheets/data.xml'] = worksheet(rows)
    if (change) change(parts)
    const data = Object.entries(parts).map(([name, part]) => [name, Buffer.from(xml + part)])
    return zip(data, mode).toString('hex')
}

// 独立核对契墨写出的固定五部件、引用链和 inlineStr 单元格。只对受信写入器的输出取值。
function checkWritten(hex, rows) {
    const read = fn => buffer => fn(new TextDecoder('utf-8',{fatal:true}).decode(buffer))
    const attr = (tag, name) => {
        const match = new RegExp(`\\s${name}=(["'])(.*?)\\1`).exec(tag)
        assert(match, '缺少属性 ' + name)
        return match[2]
    }
    let sheet
    checkZip(hex, [
        ['[Content_Types].xml',read(s => {
            assert(s.includes(xlsx+'sheet.main+xml') && s.includes(xlsx+'worksheet+xml'))
        })],
        ['_rels/.rels',read(s => assert.equal(attr(s,'Target'),'xl/workbook.xml'))],
        ['xl/workbook.xml',read(s => {
            assert(s.includes(main) && s.includes(office))
            sheet = attr(s,'r:id')
        })],
        ['xl/_rels/workbook.xml.rels',read(s => {
            assert.equal(attr(s,'Id'),sheet)
            assert.equal(attr(s,'Target'),'worksheets/sheet1.xml')
            assert.equal(attr(s,'Type'),office+'/worksheet')
        })],
        ['xl/worksheets/sheet1.xml',read(s => {
            assert(s.includes(main))
            const found = Array.from(s.matchAll(/<row\b([^>]*)>(.*?)<\/row>/gs))
            assert.equal(found.length, rows.length)
            for (const [i, [, attrs, body]] of found.entries()) {
                assert.equal(attr(attrs,'r'),String(i+1))
                const cells = Array.from(body.matchAll(/<c\b([^>]*)>(.*?)<\/c>/gs))
                assert.equal(cells.length, rows[i].length)
                for (const [j, [, tags, contents]] of cells.entries()) {
                    assert.equal(attr(tags,'r'), col(j+1)+(i+1))
                    assert.equal(attr(tags,'t'), 'inlineStr')
                    const text = /^<is><t\b([^>]*)>([^<]*)<\/t><\/is>$/s.exec(contents)
                    assert(text, '期望纯文本单元格')
                    assert.equal(attr(text[1],'xml:space'), 'preserve')
                    assert.equal(text[2], encode(rows[i][j]))
                }
            }
        })]
    ])
}

const answer = expected => result => assert.deepEqual(JSON.parse(result), expected)
const invalid = expected => expected instanceof RegExp
function read(add, rows, expected, options) {
    add('XLSX读', '', invalid(expected) ? expected : answer(expected), {值:[book(rows, options)]})
}
function write(add, rows, error) {
    add('XLSX写', JSON.stringify(rows), error || (hex => checkWritten(hex, rows)))
}
function merge(add, books, expected) {
    add('XLSX合并', '', invalid(expected) ? expected : answer(expected), {值:books})
}

function fixtures(add) {
    for (const [n, name] of [[1,'A'],[26,'Z'],[27,'AA'],[52,'AZ'],[53,'BA'],[702,'ZZ'],
        [703,'AAA'],[1024,'AMJ'],[1025,'AMK']]) assert.equal(col(n), name)

    // ISO 日期、日期时间、序列号和科学记数法均原样传给调用者，布尔值转换为中文。
    const raw = row(1, value('A1','d','2024-02-29') + value('B1','d','2024-02-29T03:04:05Z') +
        value('C1','n','45292') + '<c r="D1"><v>-1.23E+3</v></c>' + value('E1','str','0012')) +
        row(2, value('A2','b','1') + value('B2','b','0') + value('C2','b','true') + value('D2','b','false'))
    const typed = [['2024-02-29','2024-02-29T03:04:05Z','45292','-1.23E+3','0012'],['真','假','真','假','']]
    for (const mode of ['deflate','store','mix','stream']) {
        read(add, raw, typed, {mode,extra:true,absolute:mode==='mix'})
    }
    read(add, raw, typed, {extra:true,targetMode:'Internal'})
    for (const targetMode of ['External','internal','']) {
        read(add, raw, /工作表关系不合法或引用了外部文件/, {extra:true,targetMode})
    }
    const shared = '<si><t>北&amp;南</t></si><si><r><t>🌊</t></r><r><t>𠀀e&#x301;</t></r></si>'
    const rich = '<c r="D1" t="inlineStr"><is><r><t>&#x1F30A;&#13;</t></r>' +
        '<r><t><![CDATA[<保持> &]]></t></r></is></c>'
    read(add, row(1,value('A1','s','1')+value('B1','s','0')+value('C1','s','1')+rich),
        [['🌊𠀀é','北&南','🌊𠀀é','🌊\r<保持> &']], {shared})
    read(add, '<row><c/><c t="inlineStr"><is><t xml:space="preserve"> &apos;&quot;\r\n </t></is></c></row>',
        [['',' \'"\n ']])
    read(add, '', [])
    read(add, row(2,inline('B2','甲'))+row(4,inline('C4','乙')),
        [['','',''],['','甲',''],['','',''],['','','乙']])
    const wide = Array(1024).fill('')
    const edges = [1,26,27,52,53,702,703,1024]
    const cells = edges.map(n => {
        wide[n-1] = col(n)+'列'
        return inline(col(n)+'1',wide[n-1])
    }).join('')
    read(add, row(1,cells), [wide])
    write(add, [wide])
    read(add, row(50000,inline('A50000','末行')), [...Array(49999).fill(['']), ['末行']])
    const text = [' 日期 ','2024-02-29','0007','𠀀🌊e\u0301','<甲> & "乙"','回车\r换行\n制表\t','']
    write(add, [text, ['=1+1','+2','-3','@甲','🌊','头尾  ','\ufeff开头']])
    write(add, [['🌊'.repeat(16383)+'甲']])
    const header = row(1, inline('A1','城市')+inline('B1','日期'))
    const day = (city, n) => row(2,inline('A2',city)+value('B2','d','2024-01-0'+n))
    const sales = book(header+day('北京',1))
    merge(add, [sales, book(header), book(header+day('杭州',2),{mode:'store'})],
        [['城市','日期'],['北京','2024-01-01'],['杭州','2024-01-02']])
    merge(add, [], /1 到 100 本工作簿/)
    merge(add, [book('')], /缺少表头/)
    merge(add, [sales, book(row(1,inline('A1','地区')+inline('B1','日期')))], /表头不同/)

    // 常见输入错误按失败回执分类。公式和错误值是有效的电子表格内容，契墨要求先转为值。
    for (const [part, error] of [
        [row(1,'<c r="A1"><f>1+1</f><v>2</v></c>'), /第 1 行存在公式/],
        [row(2,value('A2','e','#N/A')), /第 2 行存在错误或不支持/],
        [row(1,value('A1','b','2')), /布尔值或共享字符串索引无效/],
        [row(1,value('A1','s','0')), /共享字符串索引无效/],
        [row(1,value('A1','inlineStr','1')), /类型错误或值重复/],
        [row(1,'<c><v>1</v><v>2</v></c>'), /类型错误或值重复/],
        [row(1,inline('A2','错行')), /第 1 行的列号重复、地址不符或越界/],
        [row(1,inline('A1','甲')+inline('A1','乙')), /第 1 行的列号重复/],
        [row(1,inline('AMK1','越界')), /列号重复、地址不符或越界/],
        [row(1,'')+row(1,''), /行号重复或工作表超出容量/],
        [row(50001,''), /行号重复或工作表超出容量/],
        [row(245,inline('AMJ245','超出 25 万格')), /工作表超过 25 万格/]
    ]) read(add,part,error)
    read(add,row(1,value('A1','s','2')),/共享字符串索引无效/,{shared})
    const page = 'xl/worksheets/data.xml'
    for (const [change,error] of [
        [parts => { parts['xl/workbook.xml'] = `<workbook xmlns="${main}"><sheets/></workbook>` }, /没有可读取的工作表/],
        [parts => { parts['xl/_rels/workbook.xml.rels'] = rels('') }, /工作表关系不合法/],
        [parts => { delete parts[page] }, /无法读取工作表/],
        [parts => { parts[page] = `<worksheet xmlns="${main}"/>` }, /缺少工作表内容/],
        [parts => { parts[page] = `<worksheet xmlns="${main}"><sheetData/><sheetData/></worksheet>` }, /重复的工作表内容/],
        [parts => { parts[page] = `<worksheet xmlns="${main}"><sheetData><c/></sheetData></worksheet>` }, /工作表内容需要行/]
    ]) read(add,'',error,{change})
    add('XLSX读','',/工作簿 ZIP 目录有误/,{值:[Buffer.from('城市,日期\n').toString('hex')]})
    write(add, [], /需要 1 到 50000 行/)
    write(add, [[]], /列数或容量超限/)
    write(add, [Array(1025).fill('')], /列数或容量超限/)
    write(add, [['甲','乙'],['丙']], /第 2 行列数不符/)
    write(add, [['控制符\u0001']], /第 1 行存在过长内容或非法字符/)
    write(add, [['🌊'.repeat(16384)]], /第 1 行存在过长内容或非法字符/)
}

function generate(add, integer, pick) {
    const month = integer(12), day = 1+integer(28)
    const date = new Date(Date.UTC(1990+integer(80),month,day)).toISOString().slice(0,10)
    const text = Array.from({length:1+integer(8)}, () =>
        pick(['甲','e\u0301','é','𠀀','🌊','\t','\r','\n',' ','<','>','&','"',"'",'0'])).join('')
    const width = pick([4,5,25,26,27,28,52,53])
    const line = 1+integer(4), flag = integer(2)
    const ref = col(width)+line
    const expected = Array.from({length:line}, () => Array(width).fill(''))
    expected.at(-1)[0] = date
    expected.at(-1)[1] = flag ? '真' : '假'
    expected.at(-1)[width-1] = text
    const cells = value('A'+line,'d',date)+value('B'+line,'b',String(flag))+value(ref,'s','0')
    read(add, row(line,cells), expected, {
        shared:`<si><t xml:space="preserve">${encode(text)}</t></si>`,
        mode:pick(['store','deflate','mix','stream']), extra:integer(2) === 0, absolute:integer(2) === 0
    })
    write(add, [['日期','文字','开关'],[date,text,flag?'真':'假']])
    read(add, row(line,inline(col(width)+(line+1),text)), /列号重复、地址不符或越界/)
}

module.exports = {fixtures, generate}
