"""Test the standalone tool in an empty directory, with no runtime image."""
from pathlib import Path
import os, subprocess, shutil, tempfile, hashlib
root=Path(__file__).resolve().parents[1]
system=os.environ['SystemRoot']
env={'SystemRoot':system,'PATH':system+r'\System32'}
sha=lambda p:hashlib.sha256(p.read_bytes()).digest()
def invoke(*args,fail=False,contains='',allow=None):
    e=env.copy()
    if allow is not None:e['QIMO_ALLOW']=allow
    p=subprocess.run(args,cwd=d,capture_output=True,env=e,timeout=25)
    out=(p.stdout+p.stderr).decode('utf8')
    assert p.returncode==int(fail) and contains in out,(args,p.returncode,out[:300])
    return out
with tempfile.TemporaryDirectory(prefix="契墨 独立自举 ") as temp:
    d=Path(temp)
    seed=d/'qmcc.exe'
    shutil.copyfile(root/seed.name,seed)
    for p in (root/'内核').rglob('*.qm'):
        if p.name=='基座.qm':continue
        f=d/p.relative_to(root)
        f.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(p,f)
    snapshot=d/'内核/基座.qm'
    assert not snapshot.exists()
    invoke(seed,'铸基','内核/本机/运行库.qm',snapshot)
    assert sha(snapshot)==sha(root/'内核/基座.qm')
    tool=seed
    for i in range(1,4):
        dst=d/f'stage{i}.exe'
        invoke(tool,'内核/编译器.qm',dst)
        assert sha(dst)==sha(seed),i
        tool=dst
    invoke(tool,'铸基','内核/本机/运行库.qm','复铸.qm')
    assert sha(d/'复铸.qm')==sha(snapshot)
    def build(name,src):
        f=d/(name+'.qm')
        f.write_text(src,encoding='utf8')
        exe=f.with_suffix('.exe')
        invoke(tool,f,exe)
        return exe
    for i,(expr,msg) in enumerate([('9007199254740993 / 1','丢失精度'),('1 / 0','除数为零'),
            ('9223372036854775807 + 1','溢出'),('9223372036854775807 × 2','溢出'),('[5][1]','下标越界')]):
        invoke(build('保护'+str(i),'输出（'+expr+'）'),fail=True,contains=msg)
    text=build('词句','''断言 长度（分行（“”）） == 0
断言 拼接（分词（“契墨中文编程”，[“契墨”，“中文”，“中文编程”]），“/”） == “契墨/中文编程”
断言 转简体（“語言”） == “语言”
断言 转繁体（“汉字”） == “漢字”
断言 （“aB” ▷ 小写 ▷ 大写） == “AB”
断言 “ABCX” != “ABCY”
断言 “甲乙” != “甲丙”
输出（“🌱契墨”[0]）''')
    invoke(text,contains='🌱')
    files=build('文件','''写入（“离线.txt”，“一”）
写入（“离线.txt”，“二”）
断言 读取（“离线.txt”） == “二”
接 文件 = 列目录（“.”） 否则 错 { 终止（错） }
断言 长度（文件） > 2''')
    invoke(files,fail=True,allow='终端',contains='E305')
    assert not (d/'离线.txt').exists()
    invoke(files,allow='文件')
    assert (d/'离线.txt').read_text('utf8')=='二'
    for name,expected in [('书架','在架'),('回声','回声 契墨'),('量纲','37.5米')]:
        exe=d/(name+'.exe')
        invoke(tool,root/'示例'/(name+'.qm'),exe)
        if name!='量纲':invoke(exe,fail=True,allow='终端',contains='E305')
        invoke(exe,contains=expected)
    print('PASS 无基座铸基、三代自举与复铸、精度/越界、中文管道、文件、权限、量纲、数据库和 TCP')
