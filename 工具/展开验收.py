"""让 Windows 在模拟栈上逐步展开本机编译器生成的可信 PE32+ 程序。

从仓库根目录复验（64 位 Windows、64 位 Python 3，不要用 -O）。
    python -X utf8 工具/展开验收.py --全栈 .
    node 工具/语言验收.cjs ./qimo.exe

语言验收也可以单独调用本脚本，传递递归测试程序和预期合并的字符串。
    python -X utf8 工具/展开验收.py 优化.exe 只读验收甲乙

只检查受信构建产物。全栈模式只调用指定目录里的 qimo.exe、qmcc.exe 编译临时样例。
映像复制到普通数据缓冲区，不装载 DLL，也不执行待验程序的指令。
"""
from collections import Counter
import ctypes as C
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
from typing import NamedTuple


# Win64 CONTEXT 的通用寄存器从 RAX 开始按编号排列，R15 之后是 RIP。
RSP, RIP = 4, 16
NONVOLATILE = (3, 6, 7, 12, 13, 14, 15, 5)  # RBX RSI RDI R12 R13 R14 R15 RBP
CONTEXT_INTEGER_CONTROL = 0x100003


class Frame(NamedTuple):
    prologue: bytes
    epilogue: bytes
    info: bytes
    entering: tuple
    leaving: tuple


def layout(registers, local_bytes, frame_pointer=False):
    """由保存顺序与栈用量独立生成指令、UNWIND_INFO 和每条指令执行前的栈状态。"""
    prologue, pushes = b'', b''
    entering = []
    for i, reg in enumerate(registers):
        entering.append((len(prologue), 8*i, registers[:i]))
        prologue += (b'\x41' if reg >= 8 else b'') + bytes([0x50 + reg % 8])
        pushes = bytes([len(prologue), reg << 4]) + pushes  # UWOP_PUSH_NONVOL
    saved = 8*len(registers)
    if frame_pointer:
        entering.append((len(prologue), saved, registers))
        prologue += bytes.fromhex('4889E5')  # mov rbp, rsp
    entering.append((len(prologue), saved, registers))
    if local_bytes <= 128:
        prologue += bytes.fromhex('4883EC') + bytes([local_bytes])
        epilogue = bytes.fromhex('4883C4') + bytes([local_bytes])
        alloc = bytes([len(prologue), ((local_bytes//8-1) << 4) | 2])  # UWOP_ALLOC_SMALL
    else:
        prologue += bytes.fromhex('4881EC') + struct.pack('<I', local_bytes)
        epilogue = bytes.fromhex('4881C4') + struct.pack('<I', local_bytes)
        alloc = struct.pack('<BBH', len(prologue), 1, local_bytes//8)  # UWOP_ALLOC_LARGE
    codes = alloc + pushes
    info = bytes([1, len(prologue), len(codes)//2, 0]) + codes + bytes(-len(codes) % 4)
    leaving = [(0, saved+local_bytes, registers)]
    for i in reversed(range(len(registers))):
        leaving.append((len(epilogue), 8*(i+1), registers[:i+1]))
        reg = registers[i]
        epilogue += (b'\x41' if reg >= 8 else b'') + bytes([0x58 + reg % 8])
    leaving.append((len(epilogue), 0, ()))
    return Frame(prologue, epilogue+b'\xc3', info, tuple(entering), tuple(leaving))


# 顺序对应本机、普通函数、三种寄存器段、自递。第 6 类续段继承普通函数的首段。
FRAMES = (layout((5,), 896, True), layout((), 40),
          layout(NONVOLATILE, 216), layout(NONVOLATILE, 232),
          layout(NONVOLATILE, 40), layout((3,), 208))
RECURSIVE, CONTINUATION = 5, 6


def positions(body, kind):
    frame = FRAMES[1 if kind == CONTINUATION else kind]
    if kind != CONTINUATION:
        for pos, depth, pushed in frame.entering:
            yield '序言', pos, depth, pushed
    first = 0 if kind == CONTINUATION else len(frame.prologue)
    _, depth, pushed = frame.leaving[0]
    assert first < len(body)
    yield '函数体', first, depth, pushed
    if kind == RECURSIVE:
        # 保留原递归专项的第二个函数体位置和返回序列检查。
        assert body.endswith(frame.epilogue) and len(body) > 12
        yield '函数体', 12, depth, pushed
    # 同一个函数可能有多条返回路径，逐个验证 add、各次 pop 和 ret。
    at = body.find(frame.epilogue, first)
    while at != -1:
        for pos, depth, pushed in frame.leaving:
            yield '尾声', at+pos, depth, pushed
        at = body.find(frame.epilogue, at+len(frame.epilogue))


def restore(unwind, base, entry, pc, ret, depth, pushed, location):
    stack = C.create_string_buffer(3072)
    incoming = ((C.addressof(stack)+2048) & ~15)+8
    C.c_uint64.from_address(incoming).value = ret
    storage = C.create_string_buffer(1280)
    ctx = (C.addressof(storage)+15) & ~15
    C.c_uint32.from_address(ctx+48).value = CONTEXT_INTEGER_CONTROL
    regs = (C.c_uint64 * 17).from_address(ctx+120)
    regs[RSP], regs[RIP] = incoming-depth, pc
    # 入栈的寄存器仅在栈上保留原值。未动过或已弹出的寄存器必须原样保留。
    saved = 0x123456789A
    for r in NONVOLATILE:
        regs[r] = 7 if r in pushed else saved+r
    for i, r in enumerate(pushed, 1):
        C.c_uint64.from_address(incoming-8*i).value = saved+r
    handler, establisher = C.c_void_p(), C.c_uint64()
    unwind(0, base, pc, entry, ctx, C.byref(handler), C.byref(establisher), None)
    assert (regs[RSP], regs[RIP]) == (incoming+8, ret), location
    for r in NONVOLATILE:
        assert regs[r] == saved+r, (location, '寄存器', r)


def check(path, literal=None):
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
    assert struct.unpack_from('<H', pe, opt)[0] == 0x20B
    assert u32(opt+60) == 1024
    checksum = C.WinDLL('imagehlp').CheckSumMappedFile
    checksum.argtypes = [C.c_void_p, C.c_uint32, C.POINTER(C.c_uint32), C.POINTER(C.c_uint32)]
    checksum.restype = C.c_void_p
    old, computed = C.c_uint32(), C.c_uint32()
    assert checksum(C.c_char_p(pe), len(pe), C.byref(old), C.byref(computed))
    assert old.value == computed.value == u32(opt+64) != 0
    size = u32(opt+56)
    assert 1024 <= size <= 16*1024*1024 and n in (5,6)
    image = C.create_string_buffer(size)
    base = C.addressof(image)
    sections = {}
    for j in range(n):
        p = opt+240+j*40
        name = pe[p:p+8].rstrip(b'\0')
        length, rva, stored, off = struct.unpack_from('<4I', pe, p+8)
        flags = u32(p+36)
        assert not (flags & 0x20000000 and flags & 0x80000000)
        assert name not in sections and rva+max(stored, length) <= size
        assert off+stored <= len(pe) and (name == b'.bss' or length <= stored)
        if stored:
            C.memmove(base+rva, pe[off:off+stored], stored)
        sections[name] = (rva, length, off, flags)
    start, span, at, attr = sections[b'.idata']
    assert attr == 0x40000040
    iat, count = struct.unpack_from('<II', pe, opt+112+12*8)
    assert start <= iat < iat+count <= start+span and count % 8 == 0
    assert u32(opt+120) == start and u32(opt+124) == 60
    cursor = iat
    for pos in (at,at+20):
        assert u32(pos+16) == cursor
        while True:
            assert cursor+8 <= iat+count
            ptr, = struct.unpack_from('<Q', pe, at+cursor-start)
            cursor += 8
            if not ptr:
                break
            assert iat+count <= ptr < start+span
    assert cursor == iat+count and not any(pe[at+40:at+60])
    assert {k for k, value in sections.items() if value[3] & 0x80000000} == {b'.bss'}
    text, data, pdata = (sections[s] for s in (b'.text',b'.rdata',b'.pdata'))
    assert text[3] == 0x60000020 and data[3] == pdata[3] == 0x40000040
    if literal is not None:
        data_bytes = pe[data[2]:data[2]+data[1]]
        token = literal.encode('utf8') + b'\0'
        assert token not in pe[text[2]:text[2]+text[1]]
        assert data_bytes.count(token) == 1, '字面量未合并到只读节'
    entries, count = u32(opt+136), u32(opt+140)
    assert entries == pdata[0] and 0 < count < pdata[1] and count % 12 == 0
    unwind = C.WinDLL('ntdll.dll').RtlVirtualUnwind
    unwind.argtypes = [C.c_uint32, C.c_uint64, C.c_uint64, C.c_void_p, C.c_void_p,
                       C.POINTER(C.c_void_p), C.POINTER(C.c_uint64), C.c_void_p]
    unwind.restype = C.c_void_p
    kinds, stages = Counter(), Counter()
    recursive = 0
    primary = set()
    table = pe[pdata[2]:pdata[2]+pdata[1]]
    last = text[0]
    for j in range(0, count, 12):
        row = begin, end, info = struct.unpack_from('<3I', table, j)
        assert last <= begin < end <= text[0]+text[1]
        assert entries+count <= info < entries+pdata[1] and info % 4 == 0
        last = end
        start = text[2]+begin-text[0]
        body = pe[start:start+end-begin]
        meta = info-entries
        if table.startswith(bytes.fromhex('21000000'), meta):
            # CHAININFO 必须关联本表中已验证过的普通函数首段，不能再次链接。
            assert meta+16 <= len(table)
            assert struct.unpack_from('<3I', table, meta+4) in primary
            kind = CONTINUATION
        else:
            for kind, frame in enumerate(FRAMES):
                if body.startswith(frame.prologue):
                    break
            else:
                raise AssertionError((path, j//12, '未知函数序言', hex(begin)))
            assert table.startswith(frame.info, meta), (path, j//12, '展开描述与序言不一致')
            if kind == 1:
                primary.add(row)
        kinds[kind] += 1
        for phase, offset, depth, pushed in positions(body, kind):
            location = (str(path), j//12, kind, phase, offset)
            restore(unwind, base, base+entries+j, base+begin+offset, base+text[0]+24,
                    depth, pushed, location)
            stages[phase] += 1
            if kind == RECURSIVE:
                recursive += 1
    if literal is not None:
        assert recursive >= 10, '没有实际命中的自递归帧'
    print('通过  只读常量及 Windows RtlVirtualUnwind', Path(path).name,
          sum(kinds.values()), '条展开记录，', sum(stages.values()), '个位置', dict(stages))
    return kinds, stages


def full_suite(directory):
    """用当前工具链的实际程序覆盖寄存器段，用定向样例覆盖自递、连续赋值及续段。"""
    tools = Path(directory).resolve(strict=True)
    compiler = tools/'qmcc.exe'
    driver = tools/'qimo.exe'
    kinds, stages = Counter(), Counter()

    def verify(exe, literal=None):
        found, samples = check(exe, literal)
        kinds.update(found)
        stages.update(samples)
        return found

    for exe in (driver, compiler, tools/'契墨工作台.exe'):
        verify(exe)
    with TemporaryDirectory(prefix='qimo-frames-') as work:
        root = Path(work)
        src = root/'栈帧.qm'
        src.write_text("""权限（终端）
测试权限（密码服务）
函数 合计（数：整数） → 整数 {
    若 数 < 1 { 返回 0 }
    返回 数 + 合计（数 - 1）
}
函数 连写运算（初始：整数） → 整数 {
    令 可变 甲 = 初始
    令 可变 乙 = 初始
    甲 = 甲 + 2
    乙 = 甲 * 2
    甲 = 甲 - 3
    乙 = 乙 + 乙
    甲 = 甲 + 乙
    返回 甲 + 乙
}
输出（“只读验收甲乙”，“只读验收甲乙”，合计（5），连写运算（4））
测试 “仅编译验证” {
    接 样 = 安全随机（8） 否则 错 { 终止（错） }
    断言 长度（样） == 8
}
""", encoding='utf-8')
        main, test, baseline = root/'主程序.exe', root/'测试.exe', root/'基线.exe'
        for cmd in ([driver, '构建', src, main], [driver, '构建', src, test, '--测试'],
                    [compiler, '基线', src, baseline]):
            subprocess.run(cmd, cwd=root, check=True, timeout=45)
        found = verify(main, '只读验收甲乙')
        assert {4, RECURSIVE, CONTINUATION} <= found.keys(), ('样例未命中预期优化', found)
        verify(test)
        verify(baseline)
    assert set(kinds) == set(range(7)), ('展开帧种类覆盖不足', kinds)
    print('通过  全栈验收', sum(kinds.values()), '条展开记录', dict(sorted(kinds.items())),
          sum(stages.values()), '个位置', dict(stages))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('验收依赖断言，请勿使用 Python -O')
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    if sys.argv[1] == '--全栈':
        full_suite(sys.argv[2])
    else:
        check(*sys.argv[1:])
