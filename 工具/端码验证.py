from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess, sys, os, re, struct

def assemble(parts, arm, assembler):
    src = ['.text'] if arm else ['.text', '.intel_syntax noprefix']
    arch = 'aarch64' if arm else 'x86_64'
    for key,code in parts.items():
        src.extend([f'.globl qm{key}',f'qm{key}:',code])
    with TemporaryDirectory() as d:
        p = Path(d)
        (p/'check.s').write_bytes(('\n'.join(src)+'\n').encode('ascii'))
        subprocess.run([*assembler,'-target',arch+'-linux-gnu','-c','-x','assembler','-o','check.o','check.s'],cwd=d,check=True)
        elf=(p/'check.o').read_bytes()
    assert elf[:6]==b'\x7fELF\x02\x01'
    sec,=struct.unpack_from('<Q',elf,40)
    size,num,names=struct.unpack_from('<HHH',elf,58)
    sh=[struct.unpack_from('<IIQQQQIIQQ',elf,sec+i*size) for i in range(num)]
    def data(i):
        return elf[sh[i][4]:sh[i][4]+sh[i][5]]
    def string(i,pos):
        return data(i)[pos:].split(b'\0',1)[0].decode('ascii')
    by={string(names,s[0]):i for i,s in enumerate(sh)}
    assert '.rela.text' not in by and '.rel.text' not in by
    text=data(by['.text'])
    tab=by['.symtab']
    pos={}
    for i in range(0,sh[tab][5],sh[tab][9]):
        offset,info,other,idx,value,_=struct.unpack_from('<IBBHQQ',data(tab),i)
        symbol=string(sh[tab][6],offset)
        if idx==by['.text'] and re.fullmatch(r'qm[0-9]+',symbol):
            pos[int(symbol[2:])]=value
    assert set(pos)==set(parts)
    limits=[pos[i] for i in parts]+[len(text)]
    assert limits[0]==0
    return {key:text[limits[j]:limits[j+1]].hex().upper() for j,key in enumerate(parts)}

def check(source):
    for arm,key in enumerate(['x64','arm64','linux-arm64']):
        lines=source.split('# <'+key+'>\n')[1].split('# </'+key+'>')[0].splitlines()
        code={}
        got={}
        asm=[]
        for l in lines:
            if l.startswith('    # '):
                asm.append(l[6:])
                continue
            m=re.fullmatch(r'    指令\[(\d+)\] = “([0-9A-F]+)”',l)
            assert m is not None and asm,l
            index=int(m[1])
            assert index not in code
            code[index]='\n'.join(asm)
            got[index]=m[2]
            asm=[]
        assert not asm
        if key=='linux-arm64':
            assert set(got)=={256,257,258,259,262,263,280}
        else:
            assert len(got)>40
        actual=assemble(code,bool(arm),['clang'])
        for i,body in actual.items():
            if got[i]!=body:raise ValueError(f'{key} 模板 {i} 与独立汇编器不符')
        print(key,len(actual),'组指令与汇编器一致')

if __name__=='__main__':
    check((Path(__file__).resolve().parents[1]/'内核'/'终端指令.qm').read_text(encoding='utf-8'))
