"""Windows 桌面端到端测试。只向本进程刚编译、启动的隐藏借墨窗口发送控件消息。"""
from contextlib import contextmanager
import ctypes as ct
from ctypes import wintypes as wt
from pathlib import Path
import sqlite3
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

ROOT = Path(__file__).resolve().parents[1]
u = ct.WinDLL("user32", use_last_error=True)


def api(name, ret, *params):
    f = getattr(u, name)
    f.restype, f.argtypes = ret, list(params)
    return f


child = api("FindWindowExW", wt.HWND, wt.HWND, wt.HWND, wt.LPCWSTR, wt.LPCWSTR)
owner = api("GetWindowThreadProcessId", wt.DWORD, wt.HWND, ct.POINTER(wt.DWORD))
control = api("GetDlgCtrlID", ct.c_int, wt.HWND)
post = api("PostMessageW", wt.BOOL, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
send = api("SendMessageTimeoutW", ct.c_ssize_t, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM,
           wt.UINT, wt.UINT, ct.POINTER(ct.c_size_t))


def check(ok, why):
    if not ok:
        raise RuntimeError(why)


def children(parent, kind):
    h = None
    while True:
        h = child(parent, h, kind, None)
        if not h:
            return
        yield h


class Shelf:
    def __init__(self, process):
        self.process = process
        self.main = self.wait(lambda: next((h for h in children(None, "QimoNativeWindow") if self.owns(h)), None),
                              "等待借墨主窗口")
        self.edit = self.wait(lambda: child(self.main, None, "Edit", None), "等待书名框")
        self.listing = self.wait(lambda: child(self.main, None, "ListBox", None), "等待藏书列表")
        self.wait(lambda: len(list(children(self.main, "Button"))) == 4, "等待操作按钮")
        self.wait(lambda: any("0" in t or "1" in t for t in self.labels()), "等待书架加载")

    def wait(self, predicate, why):
        deadline = monotonic() + 20
        while True:
            check(self.process.poll() is None, "窗口异常退出 " + why)
            value = predicate()
            if value:
                return value
            check(monotonic() < deadline, why + "超时")
            sleep(0.03)

    def owns(self, h):
        pid = wt.DWORD()
        return h and self.process.poll() is None and owner(h, ct.byref(pid)) and pid.value == self.process.pid

    def message(self, h, code, arg=0, data=0):
        check(self.owns(h), "测试窗口已经关闭")
        result = ct.c_size_t()
        check(send(h, code, arg, data, 0x22, 10000, ct.byref(result)), "控件未响应 " + hex(code))
        return ct.c_ssize_t(result.value).value

    def text(self, h):
        buf = ct.create_unicode_buffer(4096)
        self.message(h, 0x000D, len(buf), ct.addressof(buf))  # WM_GETTEXT
        return buf.value

    def labels(self):
        return [self.text(h) for h in children(self.main, "Static")]

    def write(self, title):
        buf = ct.create_unicode_buffer(title)
        check(self.message(self.edit, 0x000C, 0, ct.addressof(buf)), "无法写入书名")
        check(self.text(self.edit) == title, "书名未正确写入")

    def click(self, name, hint):
        h = next((h for h in children(self.main, "Button") if self.text(h) == name), None)
        check(h, "找不到按钮 " + name)
        self.message(h, 0x00F5)  # BM_CLICK
        self.wait(lambda: any(hint in s for s in self.labels()), name + " 后应提示 " + hint)

    def row(self, title, state):
        check(self.message(self.listing, 0x018B) == 1, "书架记录数不是一")
        length = self.message(self.listing, 0x018A)  # LB_GETTEXTLEN
        check(0 < length < 4096, "列表项长度异常")
        buf = ct.create_unicode_buffer(length + 1)
        self.message(self.listing, 0x0189, 0, ct.addressof(buf))
        check(buf.value.startswith(state) and buf.value.endswith(title), "书名或状态不符 " + buf.value)
        check(any("1" in x for x in self.labels()), "界面数量未更新")

    def select(self, title):
        self.write("")
        check(self.message(self.listing, 0x0186) == 0, "无法选择第一行")
        # LB_SETCURSEL 不产生 LBN_SELCHANGE，显式通知父窗口。
        self.message(self.main, 0x0111, control(self.listing) | (1 << 16), self.listing)
        self.wait(lambda: self.text(self.edit) == title, "选中记录后填入书名")


@contextmanager
def window(exe, db):
    si = sp.STARTUPINFO()
    si.dwFlags |= sp.STARTF_USESHOWWINDOW
    si.wShowWindow = sp.SW_HIDE
    with sp.Popen([exe, db], cwd=exe.parent, startupinfo=si, creationflags=sp.CREATE_NO_WINDOW,
                  stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL) as proc:
        try:
            view = Shelf(proc)
            yield view
            check(view.owns(view.main) and post(view.main, 0x0010, 0, 0), "关闭窗口失败")
            check(proc.wait(timeout=15) == 0, "关闭窗口时失败")
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


def exercise(tool, project, english=False):
    add, lend, back = ("Add", "Lend", "Return") if english else ("入库", "借出", "归还")
    available, loan = ("Available", "On loan") if english else ("在架", "在借")
    title = "The Book of Mountains and Seas" if english else "山海经"
    with TemporaryDirectory(prefix="qimo-shelf-") as folder:
        exe, db = Path(folder) / "借墨.exe", Path(folder) / "独立书架.db"
        sp.run([tool, "构建", project, exe, "--窗口", "--严查"], cwd=folder, check=True, timeout=90,
               creationflags=sp.CREATE_NO_WINDOW)
        with window(exe, db) as shelf:
            shelf.write(title)
            shelf.click(add, "Added" if english else "已入库")
            shelf.row(title, available)
            shelf.select(title)
            shelf.click(lend, "Checked out" if english else "已借出")
            shelf.row(title, loan)
            shelf.click(lend, "Already on loan" if english else "不允许")
            shelf.row(title, loan)
        check(db.is_file(), "没有使用临时书架")
        with window(exe, db) as shelf:
            shelf.row(title, loan)
            shelf.select(title)
            shelf.click(back, "Returned" if english else "已归还")
            shelf.row(title, available)
            shelf.click(add, "Title already exists" if english else "已登记")
            shelf.row(title, available)
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        try:
            data = conn.execute("SELECT 书名, 状态 FROM 书目").fetchall()
            check(data == [(title, "在架")], "持久化结果与界面不一致")
            check(conn.execute("PRAGMA integrity_check").fetchone() == ("ok",), "书架完整性检查失败")
        finally:
            conn.close()
        print("通过  实际窗口入库、选中、借出、拒绝重借、重开、归还、拒绝重名与只读数据库复核", project.name)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("用法  python 工具/窗口验收.py qimo.exe")
    exercise(Path(sys.argv[1]).resolve(strict=True), ROOT / "示例" / "借墨")
