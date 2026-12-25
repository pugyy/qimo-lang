# Launch only a new, hidden window in a temporary directory. Exercise its actual Win32 controls.
from pathlib import Path
from ctypes import wintypes as W
import ctypes as C, subprocess as sp, tempfile, time, os, sqlite3
root=Path(__file__).resolve().parents[1]
env=dict(os.environ,PATH=os.environ["SystemRoot"]+r"\System32",QIMO_ALLOW="窗口、数据库、文件、终端")
u=C.WinDLL("user32")
u.GetDlgItem.argtypes=[W.HWND,C.c_int]; u.GetDlgItem.restype=W.HWND
u.SendMessageW.argtypes=[W.HWND,W.UINT,W.WPARAM,W.LPARAM]; u.SendMessageW.restype=C.c_ssize_t
u.GetWindowThreadProcessId.argtypes=[W.HWND,C.POINTER(W.DWORD)]
u.GetWindowTextW.argtypes=[W.HWND,W.LPWSTR,C.c_int]
u.PostMessageW.argtypes=[W.HWND,W.UINT,W.WPARAM,W.LPARAM]
u.GetClassNameW.argtypes=[W.HWND,W.LPWSTR,C.c_int]
callback=C.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM)
def until(fn):
    for i in range(150):
        if proc.poll() is not None:
            raise AssertionError((proc.returncode,proc.stderr.read().decode("utf8","replace")))
        if fn():return
        time.sleep(.03)
    raise AssertionError('GUI timeout')
def title(h):
    b=C.create_unicode_buffer(600)
    u.SendMessageW(h,13,len(b),C.addressof(b))
    return b.value
def send(h,m,w=0,l=0):
    return u.SendMessageW(h,m,w,l)
with tempfile.TemporaryDirectory(prefix="QimoGUI-") as tmp:
    d=Path(tmp)
    app=d/"借墨.exe"
    db=d/"书.db"
    sp.run([root/'qmcc.exe','窗口',root/'示例/借墨/主程序.qm',app],env=env,cwd=d,check=True,timeout=15)
    assert app.read_bytes()[220:222]==b'\x02\x00'
    si=sp.STARTUPINFO()
    si.dwFlags=sp.STARTF_USESHOWWINDOW
    si.wShowWindow=sp.SW_HIDE
    proc=sp.Popen([app,db],env=env,cwd=d,stdout=sp.PIPE,stderr=sp.PIPE,startupinfo=si)
    wins=[]
    @callback
    def locate(h,l):
        pid=W.DWORD()
        u.GetWindowThreadProcessId(h,C.byref(pid))
        if pid.value==proc.pid:
            buf=C.create_unicode_buffer(256)
            u.GetClassNameW(h,buf,256)
            if buf.value=="QimoNativeWindow":wins.append(h)
        return True
    try:
        until(lambda:u.EnumWindows(locate,0) and wins)
        win=wins[0]
        control=lambda i:u.GetDlgItem(win,i)
        until(lambda: control(9) and '输入书名' in title(control(9)))
        print('原生窗口',title(win))
        assert all(control(i) for i in range(1,10))
        book=C.create_unicode_buffer("山海经🌊")
        send(control(3),12,0,C.addressof(book))
        def action(i,msg):
            send(control(i),245)
            until(lambda:msg in title(control(9)))
            print(title(control(9)))
        action(4,'已入库')
        assert send(control(6),395)==1
        send(control(6),390,0)
        u.PostMessageW(win,273,65536+6,control(6))
        until(lambda:title(control(3))==book.value)
        action(7,'已借出')
        action(7,'不允许')
        action(8,'已归还')
        u.PostMessageW(win,16,0,0)
        assert proc.wait(timeout=7)==0
        conn=sqlite3.connect(db)
        try:assert conn.execute('SELECT * FROM 书目').fetchall()==[(book.value,"在架")]
        finally:conn.close()
        print('PASS 隐藏原生窗口、控件事件、SQLite 持久化')
    finally:
        if proc.poll() is None:
            proc.kill();proc.wait()
