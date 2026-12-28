// Windows 离线网络验收。真实客户端只访问动态分配的本机端口，公网解析使用临时运行库和内存中的地址链。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {execFile,spawnSync} = require('node:child_process')
const qimo = path.resolve(process.argv[2] || 'qimo.exe')
const kernel = path.resolve(process.argv[3] || '内核')
const root = fs.mkdtempSync(path.join(os.tmpdir(),'qimo-http 网络-'))
const temp = name => path.join(root,name)
const sample = temp('网络试验.qm')
const client = temp('网页客户端.exe')
const local = temp('离线客户端.exe')
const seed = 0x514d2026
let state = seed
function pick(n) {
    state = (Math.imul(state,1664525)+1013904223)>>>0
    return Math.floor(state*n/0x100000000)
}
function compile(exe,...args) {
    const r = spawnSync(exe,args,{windowsHide:true,encoding:'utf8',timeout:120000})
    if (r.error) throw r.error
    assert.equal(r.status,0,[...args,r.stdout,r.stderr].join('\n').slice(0,1000))
}
function submit(exe,cases) {
    const input = cases.map(([c])=>JSON.stringify({方法:'GET',请求头:{},正文:'',超时:5000,上限:1024,域名:[],...c})).join('\n')+'\n结束\n'
    return new Promise((resolve,reject)=>{
        const child = execFile(exe,[],{windowsHide:true,timeout:120000,maxBuffer:8<<20,encoding:'utf8'},(err,out,diag)=>{
            if (err) return reject(new Error(err.message+'\n'+diag.slice(0,600)+'\n'+out.slice(-250)))
            try {
                const results = out.trimEnd().split(/\r?\n/).map(line=>JSON.parse(line))
                assert.equal(results.length,cases.length,diag.slice(0,300))
                cases.forEach(([c,check],i)=>{
                    try { check(results[i]) }
                    catch (e) { throw new Error('#'+i+' '+JSON.stringify(c).slice(0,150)+' → '+JSON.stringify(results[i]).slice(0,180)+'\n'+e.message.slice(0,350)) }
                })
                resolve()
            } catch (e) { reject(e) }
        })
        child.stdin.on('error',err=>{if (err.code!=='EPIPE') reject(err)})
        child.stdin.end(input)
    })
}
const text = value => actual=>assert.deepEqual(actual,['文本',value])
const denied = pattern => actual=>{
    assert.equal(actual[0],'拒绝')
    assert.match(actual[1],pattern)
}
function response(status,bytes='',headers={}) {
    return actual=>{
        assert.equal(actual[0],String(status))
        assert.equal(actual[2],Buffer.from(bytes).toString('base64'))
        const h = JSON.parse(actual[1])
        for (const [k,v] of Object.entries(headers)) assert.deepEqual(h[k],v,k)
    }
}
const program = `权限（终端，网络）
结构 试项（接口：文本，地址：文本，方法：文本，请求头：字典[文本]，正文：文本，超时：整数，上限：整数，域名：列表[文本]）
操作 提交样例（项：试项） → 回执[列表[文本]] {
    若 项.接口 == “编码” { 返回 成功（[“文本”，网址编码（项.地址）]） }
    若 项.接口 == “解码” {
        接 答 = 网址解码（项.地址）
        返回 成功（[“文本”，答]）
    }
    若 项.接口 == “读取” {
        接 答 = 网页读取（项.地址）
        返回 成功（[“文本”，答]）
    }
    若 项.接口 == “提交” {
        接 答 = 网页提交（项.地址，项.正文，项.方法）
        返回 成功（[“文本”，答]）
    }
    若 项.接口 == “公网” {
        接 答 = 公网读取（项.地址，项.域名）
        返回 成功（[“文本”，答]）
    }
    令 体 = 编码UTF8（项.正文）
    若 项.接口 == “限定” {
        接 答 = 网页请求（项.方法，项.地址，项.请求头，体，项.超时，项.上限，项.域名）
        返回 成功（[文本（答.状态码），JSON（答.响应头），Base64编码（答.正文）]）
    }
    断言 项.接口 == “请求”
    接 答 = 网页请求（项.方法，项.地址，项.请求头，体，项.超时，项.上限）
    返回 成功（[文本（答.状态码），JSON（答.响应头），Base64编码（答.正文）]）
}
当 真 {
    接 行 = 输入行（） 否则 错 { 终止（错） }
    若 行 == “结束” { 跳出 }
    接 项 = 解码（行，试项） 否则 错 { 终止（错） }
    接 答 = 提交样例（项） 否则 错 {
        输出（JSON（[“拒绝”，错]））
        继续
    }
    输出（JSON（答））
}
`

// 仅替换临时副本中的系统解析与释放。保留原生 WinHttpCrackUrl、域名复核、逐项地址筛选和首个地址选择。
// 解析结束即把结果放进回执，移除所有建立会话和连接的语句，拒绝依靠公网连通性决定成败。
const answers = `
函数 样本地址(a,b,c,d,next) {
    令 p=数据(新文(0,88))
    存低字(p+4,2); 存(p+16,16); 存(p+32,p+72); 存(p+64,next)
    存十六(p+72,2)
    存八(p+76,a); 存八(p+77,b); 存八(p+78,c); 存八(p+79,d)
    返回 p
}
函数 样本查址(host,ptr,limit) {
    若 低字(limit)>15 或 低字(limit+4)>=1000000 或 非 取(limit) { 返回 1 }
    若 文串同(host,"timeout.invalid") { 返回 10060 }
    若 文串同(host,"slow.invalid") { Sleep(70) }
    若 文串同(host,"empty.invalid") { 返回 1 }
    令 ip=样本地址(8,8,4,4,0)
    若 文串同(host,"mixed.invalid") { ip=样本地址(8,8,8,8,样本地址(127,0,0,1,0)) }
    若 文串同(host,"private.invalid") { ip=样本地址(10,0,0,1,ip) }
    若 文串同(host,"pair.invalid") { ip=样本地址(1,1,1,1,ip) }
    若 文串同(host,"family.invalid") { 存低字(ip+4,23) }
    若 文串同(host,"short.invalid") { 存(ip+16,8) }
    若 文串同(host,"null.invalid") { 存(ip+32,0) }
    若 文串同(host,"inner.invalid") { 存十六(ip+72,23) }
    令 parts=分(host,文("."))
    若 长(parts)==6 且 文串同(项(parts,4),"ip") {
        令 i=0
        当 i<4 {
            存八(ip+76+i,还数(解析(项(parts,i))))
            i=i+1
        }
    }
    存(ptr,ip)
    返回 0
}
`
function offlineClient() {
    const src = name=>temp('内核/'+name)
    fs.mkdirSync(src('本机'),{recursive:true})
    for (const sub of ['','本机']) {
        for (const entry of fs.readdirSync(path.join(kernel,sub),{withFileTypes:true})) {
            if (!entry.isFile() || ['网基.qm','基座.qm'].includes(entry.name)) continue
            if (!entry.name.endsWith('.qm') && entry.name!=='契墨印.ico') continue
            fs.copyFileSync(path.join(kernel,sub,entry.name),src(path.join(sub,entry.name)))
        }
    }
    const dns = src('本机/公网.qm'), web = src('本机/网页.qm')
    // system.invalid 只向系统解析数字回环地址。核对真实的参数、重叠 I/O 和释放路径，无需外网。
    const lookup = '派(系统(2,"GetAddrInfoExW"),name,0,12,0,hints,址(list),址(limit),ov,0,址(handle))'
    const release = '派(系统(2,"FreeAddrInfoExW"),list)'
    const fixture = fs.readFileSync(dns,'utf8')
        .replace('令 name=宽(合(host,文(".")))','令 name=宽(文("127.0.0.1"))')
        .replace('令 rc='+lookup, '令 rc=0\n    若 文串同(host,"system.invalid") { rc='+lookup+' } 否则 { rc=样本查址(host,址(list),址(limit)) }')
        .replaceAll(release,'若 文串同(host,"system.invalid") { '+release+' }')
    assert.ok(fixture.includes('样本查址(host,址(list),址(limit))') && fixture.includes('令 name=宽(文("127.0.0.1"))'))
    assert.ok(fixture.split('若 文串同(host,"system.invalid")').length===4)
    fs.writeFileSync(dns,fixture+'\n'+answers)
    const code = fs.readFileSync(web,'utf8')
    const open = code.indexOf('函数 网开(')
    const cut = code.indexOf('令 path=',open)
    const end = code.indexOf('函数 网页(',cut)
    assert.ok(open>=0 && cut>open && end>cut && code.slice(open,cut).includes('公网解析(checked,err,deadline)'))
    const offline = code.slice(0,cut)+'若 非 pin { 返回 形错(err,"缺少允许列表") }\n    存(err,合(文("样本 "),pin))\n    返回 0\n}\n'+code.slice(end)
    assert.doesNotMatch(offline,/WinHttpOpen|WinHttpConnect/)
    fs.writeFileSync(web,offline)
    const cc = temp('离线编译器.exe')
    compile(qimo,'铸基',src('本机/运行库.qm'),src('基座.qm'))
    compile(qimo,'铸具',src('编译器.qm'),cc)
    compile(cc,sample,local)
}
function signatures() {
    const invalid = [
        '网页请求（“GET”，“”，字典（），编码UTF8（“”），500，80，[1]）',
        '网页请求（“GET”，“”，字典（），编码UTF8（“”），500，80，[“a.invalid”]，[“b.invalid”]）',
        '公网读取（“”，[1]）',
        '公网读取（“”）'
    ]
    const file = temp('类型反例.qm')
    for (const call of invalid) {
        fs.writeFileSync(file,'输出（'+call+'）\n')
        const r = spawnSync(qimo,['检查',file],{windowsHide:true,encoding:'utf8',timeout:20000})
        if (r.error) throw r.error
        assert.ok(r.status>0 && (r.stdout+r.stderr).includes('[E107]'),call)
    }
    console.log('通过  公网参数类型和个数检查',invalid.length,'项')
}
async function codec() {
    const batch = []
    function decode(s) {
        let expected
        try { expected = text(decodeURIComponent(s)) }
        catch { expected = denied(/\[E113\]/) }
        batch.push([{接口:'解码',地址:s},expected])
    }
    const alphabet = Array.from("AZaz09-_.~+?#%/\\ \0\r\n\t:()'!*中𠀀🖋")
    for (const s of ['%','%0','%0g','%zz','%00','%20+%2b','%7F','%C0%80','%C2','%ED%A0%80','%F4%90%80%80','%FF','%E5%A5%91','🖋%2f']) decode(s)
    for (let i=0;i<192;i++) {
        const s = Array.from({length:pick(30)},()=>alphabet[pick(alphabet.length)]).join('')
        const encoded = encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
        batch.push([{接口:'编码',地址:s},text(encoded)])
        decode(encoded)
        decode(s+'%'+pick(256).toString(16).padStart(2,'0'))
    }
    await submit(client,batch)
    console.log('通过  网址组件编码和严格 UTF-8 解码',batch.length,'项，固定种子',seed.toString(16))
}
async function publicCases() {
    const batch = []
    const host = 'qimo.invalid', url = 'https://'+host
    function add(address,allowed,pattern) {
        for (const api of ['公网','限定']) {
            batch.push([{接口:api,地址:address,域名:allowed},actual=>{
                denied(pattern)(actual)
                assert.equal(actual[1].endsWith(' [E113]'),api==='限定')
            }])
        }
    }
    const ok = /^样本 8\.8\.4\.4(?: |$)/
    const bad = /标准 DNS 主机名/
    const blocked = /拒绝非公网或保留地址/
    const allowed = [host]
    for (const s of ['', 'https://', 'http://'+host, 'HTTPS://'+host, 'file:///x', '//'+host, ' '+url, url+'/'+'a'.repeat(32768)])
        add(s,allowed,/仅接受 https/)
    for (const h of ['127.0.0.1','127.1','0x7f000001','2130706433','[::1]','[::ffff:127.0.0.1]','localhost','*.'+host,
        'x.y','a..invalid','.invalid','end.invalid.','-x.invalid','x-.invalid','a.1x','内网.invalid','x_y.invalid',
        'x'.repeat(64)+'.invalid','a'.repeat(63)+'.'+('b'.repeat(63)+'.').repeat(2)+'c'.repeat(62),'x%2ey.invalid',
        host+'@other.invalid','user:pass@'+host,host+'\\other',host+'#abc',host+'\0',host+'\n',host+' ',host+'\x7f'])
        add('https://'+h+'/',allowed,bad)
    for (const p of ['', '0','80','444','0443','+443','443:443','65536','443@x','443 ','４４３'])
        add(url+':'+p+'/x',allowed,bad)
    for (const x of [' ', '\t','\r','\n','\0','\x7f','#f','\\','?a=#f']) add(url+'/x'+x,allowed,/空白、片段/)
    for (const x of ['%','%0','%aa%z9','%G1','?x=%0g']) add(url+'/x'+x,allowed,/百分号编码无效/)
    for (const name of ['','*','*.invalid','x.1x','a..b','example.invalid:443','https://'+host,'a.invalid.','127.0.0.1','::1'])
        add(url,[host,name],/允许列表包含无效域名/)
    add(url,[],/1 到 256/)
    add(url,Array(257).fill(host),/1 到 256/)
    add(url,['other.invalid'],/不在允许列表/)
    add('https://sub.'+host,allowed,/不在允许列表/)
    add(url,Array(256).fill(host),ok)
    add('https://QIMO.Invalid:443?q=a+b%20c',['other.invalid','QiMo.InVaLiD'],ok)
    const longest = ('a'.repeat(63)+'.').repeat(3)+'b'.repeat(61)
    add('https://'+longest+'/',[longest],ok)
    add('https://pair.invalid',['pair.invalid'],/^样本 1\.1\.1\.1(?: |$)/)
    add('https://system.invalid',['system.invalid'],blocked)
    add('https://timeout.invalid',['timeout.invalid'],/公网解析超时/)
    batch.push([{接口:'限定',地址:'https://slow.invalid/',域名:['slow.invalid'],超时:25},denied(/公网解析超时.*E113/)])
    add('https://empty.invalid',['empty.invalid'],/无法解析公网/)
    for (const name of ['mixed','private','family','short','null','inner']) {
        const h = name+'.invalid'
        add('https://'+h,[h],blocked)
    }

    // 独立用 CIDR 区间核对起点、末点和相邻地址，并加入固定种子抽样。
    const ranges = ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
        '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
        '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3'].map(s=>{
            const [ip,bits] = s.split('/')
            const low = ip.split('.').reduce((a,b)=>256*a+Number(b),0)
            return [low,low+2**(32-Number(bits))]
        })
    const ips = new Set(Array.from({length:128},()=>pick(2**32)))
    for (const [lo,hi] of ranges) for (const x of [lo-1,lo,lo+1,hi-1,hi]) if (x>=0 && x<2**32) ips.add(x)
    for (const x of ips) {
        const ip = [24,16,8,0].map(n=>(x>>>n)&255).join('.')
        const h = ip+'.ip.invalid'
        add('https://'+h+'/',[h],ranges.some(([lo,hi])=>x>=lo && x<hi)?blocked:new RegExp('^样本 '+ip.replaceAll('.','\\.')+'(?: |$)'))
    }
    for (let i=0;i<96;i++) {
        const h = 'h'+pick(100000)+'.invalid'
        const prefix = 'https://'+h+(pick(2)?':443':'')+'/a?x='
        const percent = '%'+pick(256).toString(16).padStart(2,'0')
        add(prefix+percent,[h],ok)
        add(prefix+percent+'%'+['','x','0h','g0'][pick(4)],[h],/百分号编码无效/)
    }
    await submit(local,batch)
    console.log('通过  公网读取和网页请求第七参数',batch.length,'项，覆盖',ips.size,'个 IPv4 样本及混合 DNS 答案')
}
async function loopback() {
    const payload = Buffer.from('契墨🖋\0正文')
    const boundary = Buffer.concat([Buffer.alloc(32767,65),Buffer.from('契墨🖋')])
    const invalid = Buffer.from([0xf0,0x28,0x8c,0x28])
    const seen = []
    const batch = []
    const expected = []
    const server = http.createServer((req,res)=>{
        const body = []
        req.on('data',chunk=>body.push(chunk))
        req.on('end',()=>{
            seen.push([req.method,req.url,Buffer.concat(body).toString('hex'),req.headers['content-type']||'',req.headers['x-probe']||''])
            res.setHeader('Connection','close')
            const raw = data=>res.socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n'+data)
            switch (req.url) {
                case '/bom': return res.end(Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),payload]))
                case '/boundary': return res.end(boundary)
                case '/invalid': return res.end(invalid)
                case '/limit': return res.end(Buffer.alloc(8388609,65))
                case '/short': return raw('Content-Length: 8\r\n\r\nbad')
                case '/mismatch': return raw('Content-Length: 3\r\nContent-Length: 4\r\n\r\nbad')
                case '/both': return raw('Content-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nbad\r\n0\r\n\r\n')
                case '/long': return raw('X-Long: '+'z'.repeat(70000)+'\r\nContent-Length: 0\r\n\r\n')
                case '/many': return raw('X-Many: x\r\n'.repeat(266)+'Content-Length: 0\r\n\r\n')
                case '/chunk':
                    res.write(payload.subarray(0,1))
                    return res.end(payload.subarray(1))
                case '/head': res.setHeader('Content-Length','100'); return res.end()
                case '/empty': res.statusCode=204; return res.end()
                case '/error': res.statusCode=503; return res.end('服务未就绪')
                case '/echo?q=a+b%20z':
                    res.statusCode=201
                    res.setHeader('X-Repeated',['first','second'])
                    return res.end(Buffer.concat(body))
                case '/wait': return // 客户端在超时后断开，finally 中关闭剩余连接。
                case '/unexpected': res.statusCode=500; return res.end('不应收到这一跳')
                default:
                    if (req.url.startsWith('/redirect/')) {
                        res.statusCode=Number(req.url.split('/').at(-1))
                        res.setHeader('Location','/unexpected')
                        return res.end('跳转')
                    }
                    res.end(payload)
            }
        })
    })
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
    try {
        const base = 'http://127.0.0.1:'+server.address().port
        function add(api,url,check,options={},send=true) {
            const c = {接口:api,地址:base+url,...options}
            batch.push([c,check])
            if (send) {
                const method = api==='提交'?'POST':c.方法||'GET'
                const type = api==='提交'?c.方法:c.请求头?.['Content-Type']||''
                expected.push([method,url.split('#')[0],Buffer.from(c.正文||'').toString('hex'),type,c.请求头?.['X-Probe']||''])
            }
        }
        const post = {方法:'text/plain; charset=utf-8',正文:'提交🖋'}
        const failure = denied(/\[E113\]/)
        add('读取','/bom',text(payload.toString()))
        add('提交','/bom',text(payload.toString()),post)
        add('读取','/boundary',text(boundary.toString()))
        add('请求','/boundary',response(200,boundary),{上限:boundary.length})
        add('读取','/invalid',denied(/UTF-8/))
        add('读取','/limit',denied(/8 MiB/))
        add('读取','/error',denied(/HTTP 503/))
        add('请求','/error',response(503,'服务未就绪'))
        add('请求','/bom',response(200,'\ufeff'+payload.toString()))
        add('请求','/invalid',response(200,invalid))
        add('请求','/head',response(200,'',{'content-length':['100']}),{方法:'HEAD',上限:0})
        add('请求','/empty',response(204),{上限:0})
        add('请求','/echo?q=a+b%20z#frag',response(201,payload,{'x-repeated':['first','second']}),
            {方法:'PATCH',正文:payload.toString(),请求头:{'X-Probe':'loopback','Content-Type':'application/octet-stream'}})
        for (const method of ['POST','PUT','DELETE','OPTIONS'])
            add('请求','/echo?q=a+b%20z',response(201,payload),{方法:method,正文:payload.toString()})
        for (const url of ['/plain','/chunk']) {
            add('请求',url,response(200,payload),{上限:payload.length})
            add('请求',url,denied(/超过字节上限/),{上限:payload.length-1})
            add('请求',url,denied(/超过字节上限/),{上限:0})
        }
        for (const url of ['/short','/mismatch','/both','/long','/many']) add('请求',url,failure)
        for (const status of [301,302,303,307,308]) {
            const url = '/redirect/'+status
            add('读取',url,denied(new RegExp('HTTP '+status)))
            add('提交',url,denied(new RegExp('HTTP '+status)),post)
            add('请求',url,response(status,'跳转',{location:['/unexpected']}))
        }
        // 只向原始回环地址提交。拒绝项一旦发到服务端，也会使最后的请求清单断言失败。
        for (const api of ['公网','限定']) {
            add(api,'/blocked',denied(/仅接受 https/),{域名:['qimo.invalid']},false)
            add(api,'/blocked',denied(/1 到 256/),{},false)
            add(api,'/blocked',denied(/1 到 256/),{域名:Array(257).fill('qimo.invalid')},false)
            add(api,'/blocked',denied(/标准 DNS 主机名/),{地址:'https://127.0.0.1:'+server.address().port+'/',域名:['127.0.0.1']},false)
        }
        for (const mime of ['', 'text', 'a/'+'b'.repeat(255), 'text/p\r\nX: 1','text/汉'])
            add('提交','/blocked',denied(/内容类型/),{...post,方法:mime},false)
        for (const api of ['读取','请求']) {
            for (const suffix of ['\\dir','\r','\n','\0','\x7f'])
                add(api,'/blocked'+suffix,denied(/控制字符或反斜杠/),{},false)
            add(api,'/blocked',denied(/不含账号/),{地址:base.replace('//','//user:pass@')},false)
        }
        for (const options of [{超时:0},{超时:120001},{上限:-1},{上限:67108865},{方法:'TRACE'},{正文:'x'},{方法:'HEAD',正文:'x'}])
            add('请求','/blocked',failure,options,false)
        const managed = ['Host','connection','Transfer-Encoding','CONTENT-LENGTH','Upgrade','Expect','proxy-connection','Trailer','TE','Keep-Alive']
        const headers = [...managed,'','bad name','x:bad','x'.repeat(257)].map(key=>({[key]:'x'}))
        headers.push({'X-Same':'a','x-same':'b'},{X:'a\rb'},{X:'a\nb'},{X:'a\0b'},{X:'\x7f'},{X:'中文'},{X:'z'.repeat(32768)},
            Object.fromEntries(Array.from({length:129},(_,i)=>['X-'+i,'ok'])))
        for (const h of headers) add('请求','/blocked',denied(/头.*\[E113\]/),{请求头:h},false)
        add('请求','/many-request-headers',response(200,payload),{请求头:Object.fromEntries(Array.from({length:128},(_,i)=>['X-'+i,'ok']))})
        add('请求','/wait',denied(/超时.*\[E113\]/),{超时:900})
        add('请求','/after-timeout',response(200,payload))
        await submit(client,batch)
        assert.deepEqual(seen,expected,'服务端收到的请求与预期不符，检查自动跳转、重试、请求方法、参数和请求体')
        console.log('通过  真实回环客户端',batch.length,'项，仅收到预期的',seen.length,'次请求，未跟随重定向')
    } finally {
        await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    }
}
async function main() {
    fs.writeFileSync(sample,program)
    compile(qimo,'构建',sample,client)
    signatures()
    await codec()
    await loopback()
    offlineClient()
    await publicCases()
}
main().finally(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4})).catch(err=>{
    console.error(err.message)
    process.exitCode=1
})
