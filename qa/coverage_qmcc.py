"""Inventory check and native build, without running arbitrary examples."""
from pathlib import Path
import hashlib, json, os, subprocess, tempfile, sys
root=Path(__file__).resolve().parents[1]
cc=root/'qmcc.exe'
system=os.environ['SystemRoot']
env={'SystemRoot':system,'PATH':system+r'\System32'}
pending={'核价.qm','日常数量.qm','日常库.qm','任务组.qm','异步回声.qm','网页.qm','中文处理.qm','销售汇总.qm','并行索引/主程序.qm'}
examples=root/'示例'
records=[]
errors=set()
with tempfile.TemporaryDirectory() as td:
    for path in sorted([*examples.glob('*.qm'),*examples.glob('*/主程序.qm')]):
        name=path.relative_to(examples).as_posix()
        source=path.relative_to(root)
        dest=Path(td)/f'{len(records)}.exe'
        check=subprocess.run([cc,'检查',source],cwd=root,capture_output=True,env=env,timeout=15)
        build=subprocess.run([cc,source,dest],cwd=root,capture_output=True,env=env,timeout=15)
        assert check.returncode in (0,1) and check.returncode==build.returncode,(name,check,build)
        row={'source':name,'compiled':build.returncode==0}
        if build.returncode:
            errors.add(name)
            row['reason']=(check.stdout+check.stderr).decode().strip().replace(str(root),'项目')
            assert not dest.exists()
        else:
            assert dest.read_bytes()[:2]==b'MZ'
            row['bytes']=dest.stat().st_size
        records.append(row)
assert not errors-pending,errors-pending
report=dict(compiler=hashlib.sha256(cc.read_bytes()).hexdigest(),total=len(records),built=len(records)-len(errors),entries=records)
if '--record' in sys.argv:
    (root/'bench'/'自主示例.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print('PASS qmcc 检查与编译一致',report['built'],'/',len(records),'待移植',len(errors))
