"""Pass each cell as a string, including units. No shell invocation."""
import json, subprocess, os
from pathlib import Path
root=Path(__file__).resolve().parents[1]
def decide(source, table, rows, exe=None):
    tool=exe or root/('qimo.exe' if os.name=='nt' else 'qimo')
    proc=subprocess.run([tool,'批量判定',source,table],input=json.dumps(rows,ensure_ascii=False).encode('utf8'),capture_output=True,timeout=30)
    if proc.returncode:raise ValueError(proc.stderr.decode('utf8'))
    return json.loads(proc.stdout)
if __name__=='__main__':
    print(decide(root/'示例/中文规则.qm','运费',[['会员','49元'],['会员','50元']]))
