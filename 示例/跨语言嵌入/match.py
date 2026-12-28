"""用 Python 标准库加载受信任的 Win64 刻印表。参数为已按精度换算的整数。"""
import ctypes
import json
from pathlib import Path
import re
import sys


class Table:
    def __init__(self, filename):
        if sys.platform != "win32" or ctypes.sizeof(ctypes.c_void_p) != 8:
            raise OSError("请使用 Windows x64 Python")
        self.lib = ctypes.WinDLL(str(Path(filename).resolve(strict=True)))
        # qimo_meta 是字节数组的数据符号，不能把首八字节当指针读取。
        first = ctypes.c_char.in_dll(self.lib, "qimo_meta")
        raw = ctypes.string_at(ctypes.addressof(first))
        self.meta = json.loads(raw.decode("utf-8"))
        if self.meta.get("abi") != 1:
            raise ValueError("不支持的 ABI")
        self.match = self.lib.qimo_match
        self.match.argtypes = [ctypes.c_int64] * len(self.meta["inputs"])
        self.match.restype = ctypes.c_int32

    def decide(self, *cells):
        if len(cells) != len(self.match.argtypes):
            raise ValueError("参数个数不匹配")
        if any(type(n) is not int or not -(1 << 63) <= n < (1 << 63) for n in cells):
            raise ValueError("需要有符号 64 位整数")
        row = self.match(*cells)
        if row == 0:
            raise ValueError("输入不合法")
        if not 1 <= row <= len(self.meta["rows"]):
            raise ValueError("行号超出元数据")
        data = self.meta["rows"][row - 1]
        return {"row": row, "value": data["value"], "reason": data["reason"]}


if __name__ == "__main__":
    try:
        file, *args = sys.argv[1:]
        if not all(re.fullmatch(r"-?[0-9]+", s) for s in args):
            raise ValueError("需要十进制整数")
        answer = Table(file).decide(*(int(s) for s in args))
        sys.stdout.buffer.write((json.dumps(answer, ensure_ascii=False) + "\n").encode("utf-8"))
    except (OSError, ValueError, KeyError, AttributeError) as exc:
        sys.stderr.buffer.write((str(exc) + "\n").encode("utf-8"))
        sys.exit(1)
