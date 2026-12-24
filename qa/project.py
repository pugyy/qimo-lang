from pathlib import Path
import json,hashlib,zipfile,os,tempfile,subprocess,shutil
base=Path(__file__).resolve().parents[1]
count=0
def cli(*args,expect='',fail=False,exe=base/'qimo.exe',cwd=base,blank=False):
    global count
    p=subprocess.run([exe,*args],cwd=cwd,capture_output=True,encoding='utf8',timeout=120,env=dict(os.environ,PATH='',GOROOT='',GOPATH='') if blank else None)
    s=p.stdout+p.stderr
    if expect not in s or (p.returncode!=0)!=fail:raise RuntimeError((args,p.returncode,s))
    count+=1
    return s
cli('测试','qa/判表.qm',expect='空字段和引号往返')
cli('测试','示例/泛型.qm',expect='泛型与回执')
cli('试判','示例/运费.qm','运费','会员','49元',expect='5元')
cli('试判','示例/运费.qm','运费','会员','50元',expect='0元')
cli('试判','示例/运费.qm','运费','其他','50元',fail=True,expect='没有成员')
cli('试判','示例/运费.qm','运费','普通','50秒',fail=True,expect='单位')
cli('试判','示例/运费.qm','运费','普通','50元+1元',fail=True)
cli('试判','示例/运费.qm','运费','普通','50元','1',fail=True)
cli('试判','qa/判表.qm','范畴','-9223372036854775808',expect='最小')
cli('试判','qa/判表.qm','范畴','9223372036854775807',expect='最大')
cli('推演','示例/寄单',expect='12 个分区')
cli('契单','示例/寄单',expect='判表 运费')
x=cli('对照','示例/寄单/旧版.qm','示例/寄单','运费',expect='结果变化 1，仅依据变化 2')
assert '50元 至 79元' in x
cli('对照','示例/寄单','示例/寄单','运费',expect='结果变化 0，仅依据变化 0')
atlas=json.loads(cli('图谱','示例/寄单'))[0]
assert atlas['cells']==12 and atlas['rows'][0]['bounds'][1][0]=='-9223372036854775808'
cli('测试','示例/寄单',expect='测试完成  5 项')
cli('运行','示例/寄单',expect='A004,0,普通订单满 99 元免邮')
with tempfile.TemporaryDirectory(prefix='契墨 项目 ') as td:
    p=Path(td)
    cli('新建',p/'我的 项目','判表')
    cli('测试','.',cwd=p/'我的 项目',expect='12 个分区')
    def write(name,s):
        f=p/name;f.write_text(s,'utf8');return f
    config=write('契墨.json','{"名称":"例","入口":"主.qm","附带":[]}')
    write('甲.qm','函数 计(数:整数)->整数{返回 数+1};函数 取(数:整数)->整数{返回 计(数)};私有 函数 内部()->整数{返回 0}')
    write('乙.qm','函数 计(数:整数)->整数{返回 数+2}')
    head='引入 "甲.qm" 为 左; 引入 "乙.qm" 为 右;'
    main=write('主.qm',head+'输出(左.取(1),1 ▷ 右.计,映射([1,2],右.计))')
    cli('运行',p,expect='2 3 [3 4]')
    for src,msg in [(head+'左.内部()','没有公开'),(head+'计(1)','找不到'),(head+'引入 "甲.qm"','同时'),(head+'引入 "甲.qm" 为 右','重复'),(head+'不存在.计(1)','未引入')]:
        main.write_text(src,'utf8');cli('检查',p,fail=True,expect=msg)
    main.write_text('测试 “拒绝” {断言 假}','utf8')
    cli('打包',p,fail=True,expect='未交付')
    assert not (p/'例.zip').exists()
    for name in ['../越界.txt','隐私.key.pem','错.exe','目录/订单.csv']:
        config.write_text(json.dumps({'名称':'应用','入口':'主.qm','附带':[name]}),'utf8')
        cli('打包',p,fail=True,expect='附带文件')
    pkg=p/'订单工具.zip'
    cli('打包','示例/寄单',pkg,expect='打包完成')
    cli('打包','示例/寄单',pkg,fail=True,expect='不覆盖')
    dist=p/'离线'
    with zipfile.ZipFile(pkg) as z:
        assert sorted(z.namelist())==sorted(['寄单.exe','寄单.契单.md','订单.csv','使用说明.txt'])
        z.extractall(dist)
    exe=dist/'寄单.exe'
    doc=(dist/'寄单.契单.md').read_text('utf8')
    assert hashlib.sha256(exe.read_bytes()).hexdigest() in doc
    def offline(*args,**opts):return cli(*args,exe=exe,cwd=dist,blank=True,**opts)
    offline(expect='A001,5,会员基础运费')
    offline('订单.csv','报告.csv',expect='已生成')
    raw=(dist/'报告.csv').read_bytes()
    assert 'A002,0,会员满 50 元免邮' in raw.decode()
    offline('订单.csv','报告.csv',fail=True,expect='目标已存在')
    assert raw==(dist/'报告.csv').read_bytes()
    (dist/'坏.csv').write_text('订单号,身份,金额\n甲,普通,1\n乙,未登记,8','utf8')
    offline('坏.csv','新.csv',fail=True,expect='第 3 条记录')
    assert not (dist/'新.csv').exists()
print('PASS',count,'decision, generic, namespace, project, CSV, distribution CLI cases')
