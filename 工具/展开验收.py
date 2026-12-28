"""校验可信测试程序的 PE32+ 节和递归帧。由 Windows 自身还原模拟栈，不装载或调用程序。"""
import ctypes as C
from pathlib import Path
import struct
import sys

def check(path, literal):
    if sys.platform != 'win32' or C.sizeof(C.c_void_p) != 8:
        raise RuntimeError('此项验收需要 64 位 Windows')
    pe = Path(path).read_bytes()
    assert pe[64:72] == b'QIMOPE06'
    def u32(p):
        return struct.unpack_from('<I', pe, p)[0]
    pos = u32(60)
    assert pe[pos:pos+6] == b'PE\0\0\x64\x86'
    n, = struct.unpack_from('<H', pe, pos+6)
    opt = pos+24
    assert u32(opt+60) == 1024
    checksum = C.WinDLL('imagehlp').CheckSumMappedFile
    checksum.argtypes = [C.c_void_p, C.c_uint32, C.POINTER(C.c_uint32), C.POINTER(C.c_uint32)]
    checksum.restype = C.c_void_p
    old, computed = C.c_uint32(), C.c_uint32()
    assert checksum(C.c_char_p(pe), len(pe), C.byref(old), C.byref(computed))
    assert old.value == computed.value == u32(opt+64) != 0
    size = u32(opt+56)
    assert size <= 16*1024*1024 and n in (5,6)
    image = C.create_string_buffer(size)
    base = C.addressof(image)
    sections = {}
    for j in range(n):
        p = opt+240+j*40
        name = pe[p:p+8].rstrip(b'\0')
        length, rva, stored, off = struct.unpack_from('<4I', pe, p+8)
        flags = u32(p+36)
        assert not (flags & 0x20000000 and flags & 0x80000000)
        assert rva+stored <= size and off+stored <= len(pe)
        if stored:
            C.memmove(base+rva, pe[off:off+stored], stored)
        sections[name] = (rva, length, off, flags)
    assert sections[b'.idata'][3] == 0x40000040
    assert {k for k, value in sections.items() if value[3] & 0x80000000} == {b'.bss'}
    text, data, pdata = (sections[s] for s in (b'.text',b'.rdata',b'.pdata'))
    assert text[3] == 0x60000020 and data[3] == pdata[3] == 0x40000040
    data_bytes = pe[data[2]:data[2]+data[1]]
    token = literal.encode('utf8') + b'\0'
    assert token not in pe[text[2]:text[2]+text[1]]
    assert data_bytes.count(token) == 1, '字面量未合并到只读节'
    entries, count = u32(opt+136), u32(opt+140)
    assert entries == pdata[0] and count % 12 == 0
    unwind = C.WinDLL('ntdll.dll').RtlVirtualUnwind
    unwind.argtypes = [C.c_uint32, C.c_uint64, C.c_uint64, C.c_void_p, C.c_void_p,
                       C.POINTER(C.c_void_p), C.POINTER(C.c_uint64), C.c_void_p]
    unwind.restype = C.c_void_p
    restored = 0
    last = text[0]
    prologue = bytes.fromhex('534881ECD0000000')
    epilogue = bytes.fromhex('4881C4D00000005BC3')
    for j in range(0,count,12):
        begin, end, info = struct.unpack_from('<3I',pe,pdata[2]+j)
        assert last <= begin < end <= text[0]+text[1]
        assert entries+count <= info < entries+pdata[1]
        last = end
        frame = C.string_at(base+begin,end-begin)
        if not frame.startswith(prologue):
            continue
        assert C.string_at(base+info,12) == bytes.fromhex('0108030008011A0001300000')
        assert frame.endswith(epilogue)
        cases = [(0,0),(1,8),(8,216),(12,216)]
        at = frame.find(epilogue)
        while at != -1:
            cases += [(at,216),(at+7,8),(at+8,0)]
            at = frame.find(epilogue,at+len(epilogue))
        for offset,adjust in cases:
            stack = C.create_string_buffer(2048)
            incoming = (C.addressof(stack)+1024 & ~15)+8
            ret, saved = base+text[0]+24, 0x123456789A
            C.c_uint64.from_address(incoming).value = ret
            C.c_uint64.from_address(incoming-8).value = saved
            storage = C.create_string_buffer(1280)
            ctx = (C.addressof(storage)+15) & ~15
            C.c_uint32.from_address(ctx+48).value = 0x100003
            rbx, rsp, rip = (C.c_uint64.from_address(ctx+i) for i in (144,152,248))
            rbx.value = saved if adjust==0 else 7
            rsp.value = incoming-adjust
            rip.value = base+begin+offset
            handler, establisher = C.c_void_p(), C.c_uint64()
            unwind(0,base,rip.value,base+entries+j,ctx,C.byref(handler),C.byref(establisher),None)
            assert (rbx.value,rsp.value,rip.value) == (saved,incoming+8,ret), (j,offset,adjust)
            restored += 1
    assert restored >= 10, '没有实际命中的自递归帧'
    print('通过  只读常量及 Windows RtlVirtualUnwind', restored, '个序言、函数体与尾声位置')

if __name__ == '__main__':
    check(*sys.argv[1:])
