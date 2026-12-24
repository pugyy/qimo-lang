"""Exercises exact boundaries, failed delivery, independent worksheets and the CLI bridge."""
from pathlib import Path
import hashlib,json,os,subprocess,tempfile,zipfile,xml.etree.ElementTree as ET
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
samples=root/'示例'
src=samples/'中文规则.qm'
promise=samples/'免邮约定.qmc'
count=0
def run(*args,fail=False,need='',data=None,extra=None):
    global count
    r=subprocess.run([q,*args],cwd=d,timeout=50,input=data,capture_output=True,env=dict(os.environ,**(extra or {})))
    text=(r.stdout+r.stderr).decode('utf8','replace').strip()
    assert bool(r.returncode)==fail and need in text,(args,text[:450])
    count+=1
    return text
def program(s):
    f=d/'example.qm'
    f.write_text(s,'utf8')
    return f
with tempfile.TemporaryDirectory(prefix='Ink-') as t:
    d=Path(t)
    for f in ('中文规则.qm','日常数量.qm','销售汇总.qm'):
        run('测试',samples/f,need='通过')
    run('演练',src,need='0元')
    run('演练',samples/'主程序.qm',need='14元')
    run('演练',program('输出(读取("abc"))'),fail=True,need='E501')
    run('运行',samples/'日常数量.qm',need='79.96元')
    run('检查',program('输出(2027年2月29日)'),fail=True,need='E110')
    run('运行',program('单位 人\n输出(1.2亿人,12.5%,10%3)'),need='120000000人 0.125 1')
    run('运行',program('输出(换算时间(1,"秒","小时"))'),fail=True,need='整数')
    run('运行',program('接 数=解析金额("1.234") 否则 错 {终止(错)}'),fail=True,need='精确到分')
    run('守约',src,promise,need='6 条约定')
    run('守约',samples/'寄单',promise,need='守约通过')
    s=src.read_text('utf8')
    wrong=program(s.replace('至 49元','至 50元').replace('满 50元','满 51元').split('测试')[0])
    run('检查',wrong)
    report=run('影响',src,wrong,'运费',samples/'寄单/订单.csv',need='A002')
    assert 'A001' not in report and '结果变化 1 条' in report
    run('守约',wrong,promise,fail=True,need='50元')
    run('验收',wrong,'fail.exe','--约定',promise,fail=True,need='E306')
    assert not (d/'fail.exe').exists() and not (d/'fail.契单.md').exists()
    run('密钥','qa')
    run('验收',src,'pass.exe','--约定',promise,'--key','qa.key.pem')
    receipt=d/'pass.契单.md'
    assert hashlib.sha256(promise.read_bytes()).hexdigest() in receipt.read_text('utf8')
    run('验签','pass.exe',receipt,'--pub','qa.pub.pem')
    code=run('生成测试',src,'运费',need='49元')
    run('测试',program(s+'\n'+code),need='边界快照')
    run('测试',program(s.split('测试')[0].replace('至 49元','至 50元').replace('满 50元','满 51元')+'\n'+code),fail=True,need='断言失败')
    run('助写',samples/'免邮需求.txt',promise,'提示.txt',need='提示词')
    assert '约定 运费' in (d/'提示.txt').read_text('utf8')
    run('助写',samples/'免邮需求.txt',promise,'提示.txt',fail=True)
    payload=json.dumps([['会员','49元'],['会员','50元']],ensure_ascii=False).encode()
    result=json.loads(run('批量判定',src,'运费',data=payload))
    assert [x['Value'] for x in result]==['5元','0元']
    run('批量判定',src,'运费',fail=True,data=b'[[0,0]]')
    run('导出C',src,'运费','ship.h')
    assert (d/'ship.h').read_bytes()==(root/'互通/shipping.h').read_bytes()
    run('导出C',src,'运费','ship.h',fail=True)
    run('构建','--自主',src,'rule.exe')
    assert subprocess.check_output([d/'rule.exe'],cwd=d).decode().strip()=='0元'
    for file in ('校对','取整'):
        lib=root/'扩展'/(file+'.qm')
        run('测试',lib,need='通过')
        run('入库',lib,'1.0.0','repo','样例')
    run('逛包','repo','取整',need='取整@1.0.0')
    run('新建','demo')
    run('取包','demo','repo','取整@^1.0.0')
    (d/'demo/主程序.qm').write_text('引入 "@取整"\n输出(限额(30,1,10))','utf8')
    run('核包','demo')
    run('锁定','demo')
    run('运行','demo',need='10')
    files=sorted((samples/'销售样表').glob('*.xlsx'))
    report=samples/'销售汇总.qm'
    run('运行',report,*files,need='武汉,3,20.00,6.67')
    book=d/'销售汇总.xlsx'
    with zipfile.ZipFile(book) as z:
        sheet=ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
        assert [e.text for e in sheet.iter() if e.tag.endswith('}t')][-4:]==['武汉','3','20.00','6.67']
    before=book.read_bytes()
    run('运行',report,*files,fail=True)
    assert before==book.read_bytes()
    run('运行',report,*files,fail=True,extra={'QIMO_ALLOW':'终端'},need='E305')
    run('检查',program('权限(终端)\n接 表=读工作簿("数据.xlsx") 否则 错 {终止(错)}'),fail=True,need='E304')
    print('PASS 契墨中文规则、约定、工作簿、扩展与互通',count)
