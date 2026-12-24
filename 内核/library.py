"""Maintainer tool. Pack the freestanding runtime's COFF sections and system imports.
The compiler in 编译器.qm lays out user code, resolves calls and writes the PE image.
"""
import sys, struct
from pathlib import Path
def pack(fmt,*a):return struct.pack('<'+fmt,*a)
b=Path(sys.argv[1]).read_bytes()
machine,n,_,p,c,_,_=struct.unpack_from('<HHIIIHH',b)
assert machine==0x8664
sec=[None]+[struct.unpack_from('<8sIIIIIIHHI',b,20+40*i) for i in range(n)]
assert [s[0].rstrip(b'\0') for s in sec[1:5]]==[b'.text',b'.data',b'.bss',b'.rdata']
assert sec[2][3]==0 and sec[3][3]<=4096
def symbol(i):
 name,v,s,t,sc,aux=struct.unpack_from('<8sIhHBB',b,p+18*i)
 if name[:4]==bytes(4):name=b[p+c*18+int.from_bytes(name[4:],'little'):].split(bytes(1))[0]
 return name.rstrip(bytes(1)).decode('ascii'),v,s,sc
imports=[];functions={}
i=0
while i<c:
 name,v,s,sc=symbol(i)
 if sc==2:
  if not s:
   assert name.startswith('__imp_'),name
   imports.append(name[6:])
  elif name.startswith('q_'):functions[name[2:]]=v
 i+=1+b[p+i*18+17]
idata=bytearray(60);iat={}
def add(data,a=2):
 idata.extend(bytes((-len(idata))%a));r=4096+len(idata);idata.extend(data);return r
for ix,dll in enumerate(('kernel32.dll','shell32.dll')):
 names=sorted(k for k in imports if (k=='CommandLineToArgvW')==bool(ix))
 lib=add(dll.encode()+b'\0');table=b''.join(pack('Q',add(b'\0\0'+x.encode()+b'\0')) for x in names)+bytes(8)
 lookup=add(table,8);addr=add(table,8)
 idata[20*ix:20*ix+20]=pack('IIIII',lookup,0,0,lib,addr)
 for j,k in enumerate(names):iat['__imp_'+k]=addr+8*j
assert len(idata)<4096
idata.extend(bytes(4096-len(idata)))
code=bytearray();rva={3:8192}
for i in [1,4]:
 code.extend(bytes(-len(code)%16));rva[i]=12288+len(code)
 s=sec[i];code.extend(b[s[4]:s[4]+s[3]])
for i in [1,4]:
 for j in range(sec[i][7]):
  pos,k,t=struct.unpack_from('<IIH',b,sec[i][5]+10*j)
  name,v,s,_=symbol(k);assert 4<=t<=9,(name,t)
  target=rva[s]+v if s else iat[name]
  off=rva[i]+pos-12288
  orig=struct.unpack_from('<i',code,off)[0]
  struct.pack_into('<i',code,off,orig+target-(rva[i]+pos+t))
code.extend(bytes(-len(code)%16))
# Fixed DOS and PE fields. Four sentinel words are filled by the .qm linker.
mz=bytearray(128);mz[:2]=b'MZ';mz[60]=128
pe=mz+b'PE\0\0'+pack('HHIIIHH',0x8664,3,0,0,0,240,0x22)
pe+=pack('HBBIIIIIQII',0x20b,1,0,0x11111111,4096,4096,0x22222222,12288,0x140000000,4096,512)
pe+=pack('HHHHHHIIIIHHQQQQII',6,0,1,0,6,0,0,0x33333333,512,0,3,0x8160,8388608,65536,1048576,4096,0,16)
pe+=bytes(8)+pack('II',4096,60)+bytes(14*8)
for name,vs,va,sz,off,flags in [(b'.idata',4096,4096,4096,512,0xc0000040),(b'.bss',4096,8192,0,0,0xc0000080),(b'.text',0x44444444,12288,0x11111111,4608,0x60000020)]:
 pe+=pack('8sIIIIIIHHI',name,vs,va,sz,off,0,0,0,0,flags)
assert len(pe)==512
order='safe enter leave get set drop int bool lit loc truth assert array additem put at field size unit binary not out insert builtin exit start policy take overflow borrow extend'.split()
header=pe.hex().upper()
for i in range(1,5):header=header.replace(str(i)*8,'#'+str(i)+'#')
assert header.count('#')==10
data=[header,idata.hex().upper(),code.hex().upper(),','.join(str(functions[k]) for k in order)]
dest=Path(sys.argv[2]) if len(sys.argv)>2 else Path(__file__).with_name("基座.qm")
dest.write_text('函数 基座（） → 列表[文本] { 返回 [' + ','.join('"'+s+'"' for s in data)+'] }\n','utf8')
