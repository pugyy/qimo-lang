"use strict";
// 研习台的边界是六个 WASI 接口。源码和程序在不同实例中运行，不向模块授予宿主路径或网络。
const enc = new TextEncoder(), dec = new TextDecoder();
let front;
function from64(text) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const b = atob(text), x = new Uint8Array(b.length);
  for (let i = 0; i < b.length; ++i) x[i] = b.charCodeAt(i);
  return x;
}
async function load({data, hash}) {
  if (typeof DecompressionStream !== "function") throw Error("浏览器缺少 GZip 支持。请使用较新的浏览器打开本页。");
  const packed = new Blob([from64(data)]).stream().pipeThrough(new DecompressionStream("gzip"));
  const bytes = await new Response(packed).arrayBuffer();
  if (self.crypto?.subtle) {
    const dig = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sum = Array.from(dig, b => b.toString(16).padStart(2, "0")).join("");
    if (sum !== hash.toLowerCase()) throw Error("内置编译器校验失败，请重新下载研习台。");
  } else {
    throw Error("当前环境没有 SHA-256 校验能力。请使用 HTTPS、localhost 或桌面版打开研习台。");
  }
  front = await WebAssembly.compile(bytes);
}
function wasi(module, args, input, limit) {
  const stdin = enc.encode(input), output = [[], [], []], stop = {}, argv = ["qimo",...args];
  if (argv.some(a => typeof a !== "string" || a.includes("\0"))) throw Error("参数不能含有空字符。");
  const items = argv.map(a => enc.encode(a+"\0")), bytes = items.reduce((n,a) => n+a.length, 0);
  if (bytes > 1048576 || items.length > 2048) throw Error("运行参数太长。");
  let i = 0, total = 0, code = 0, inst;
  const view = () => new DataView(inst.exports.memory.buffer);
  const api = {
    random_get(p, n) {
      const mem = inst.exports.memory.buffer;
      if (p < 0 || n < 0 || n > 65536 || p+n > mem.byteLength) return 21;
      if (!self.crypto?.getRandomValues) return 52;
      try { self.crypto.getRandomValues(new Uint8Array(mem, p, n)); }
      catch { return 29; }
      return 0;
    },
    args_sizes_get(n, b) {
      const v = view();
      v.setUint32(n,items.length,true);
      v.setUint32(b,bytes,true);
      return 0;
    },
    args_get(p,b) {
      const v = view(), mem = new Uint8Array(v.buffer);
      for (const item of items) {
        v.setUint32(p,b,true);
        mem.set(item,b);
        b += item.length;
        p += 4;
      }
      return 0;
    },
    fd_write(fd,p,n,res) {
      if (fd !== 1 && fd !== 2) return 8;
      const v = view();
      let done = 0;
      for (let j=0; j<n; ++j,p+=8) {
        const addr = v.getUint32(p,true), len = v.getUint32(p+4,true);
        total += len;
        if (total>limit || output[fd].length>=65536) throw Error("输出超过研习台限制，请减少输出或用桌面版运行。");
        if (len) output[fd].push(new Uint8Array(v.buffer,addr,len).slice());
        done += len;
      }
      v.setUint32(res,done,true);
      return 0;
    },
    fd_read(fd,p,n,res) {
      if (fd !== 0) return 8;
      const v = view(), mem = new Uint8Array(v.buffer), start = i;
      for (let j=0; j<n && i<stdin.length; ++j,p+=8) {
        const addr = v.getUint32(p,true), len = Math.min(v.getUint32(p+4,true),stdin.length-i);
        mem.set(stdin.subarray(i,i+len),addr);
        i += len;
      }
      v.setUint32(res,i-start,true);
      return 0;
    },
    proc_exit(status) { code = status; throw stop; }
  };
  inst = new WebAssembly.Instance(module, {wasi_snapshot_preview1: api});
  try { inst.exports._start(); }
  catch (e) { if (e !== stop) throw e; }
  const join = list => {
    const buf = new Uint8Array(list.reduce((n,x)=>n+x.length,0));
    let k = 0;
    for (const part of list) { buf.set(part,k); k += part.length; }
    return dec.decode(buf);
  };
  return {code, out: join(output[1]), err: join(output[2])};
}
async function perform({mode, source, file="", params=[], args=[], input=""}) {
  if (!front) throw Error("编译器尚未就绪。");
  if (enc.encode(source).length>2097152 || enc.encode(input).length>262144) throw Error("网页材料或运行输入过长。");
  const compile = ["运行","测试","下载模块"].includes(mode);
  let command = mode==="下载模块" ? "运行" : mode;
  // 用单文件源卷保留文件名，不接触本机路径。先限制原文大小，不能借工程接口放宽草稿额度。
  const single = compile || mode==="检查" || mode==="体检";
  if (single && enc.encode(source).length>262144) throw Error("网页草稿最多 256 KiB，请用桌面版编译大项目。");
  const named = single && typeof file==="string" && file.length<=240 && /^[\p{L}\p{M}\p{N} _().（）-]+\.qm$/u.test(file);
  if (named) {
    source = JSON.stringify({main:file,files:{[file]:source},locks:{}});
    command = "工程/"+command;
  }
  const t = performance.now(), m = wasi(front,[command,...params],source,compile ? 8388608 : 1048576);
  if (named && m.err) m.err=m.err.replaceAll(":工程/"+file+":",file+":");
  m.ms = performance.now()-t;
  if (!compile || m.code) return m;
  const bytes = from64(m.out.trim()), module = await WebAssembly.compile(bytes);
  if (mode==="下载模块") return {code:0,out:"",ms:m.ms,binary:bytes};
  const start = performance.now(), r = wasi(module,args,input,524288);
  r.duration = performance.now()-start;
  r.ms = m.ms;
  r.size = bytes.length;
  return r;
}
self.onmessage = async ({data}) => {
  try {
    if (data.init) { await load(data); postMessage({ready:true}); return; }
    const result = await perform(data);
    postMessage(result, result.binary ? [result.binary.buffer] : []);
  } catch (e) {
    let msg = String(e.message || e);
    if (e instanceof WebAssembly.RuntimeError || /stack|recurs/i.test(msg))
      msg = "网页执行中止。请检查递归层数、内存用量和输入规模。\n"+msg;
    if (e instanceof WebAssembly.CompileError) msg = "模块校验失败，请复制源码和下方信息反馈。\n"+msg;
    postMessage({code:1, initError:!!data.init, out:"", err:msg});
  }
};
