from pathlib import Path
import tempfile,subprocess,os,sys,json
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
count=0
def run(*args,fail=False,expect='',fmt='0'):
    global count
    r=subprocess.run([q,*args],cwd=root,capture_output=True,timeout=100,encoding='utf8',env=dict(os.environ,QIMO_FMT=fmt))
    text=r.stdout+r.stderr
    if fail!=(r.returncode!=0) or expect not in text:
        raise AssertionError((args,r.returncode,text))
    count+=1
    return text
run('测试','qa/效能.qm',expect='测试完成  8 项')
run('测试','示例/配送.qm',expect='检查 16 对')
run('运行','示例/配送.qm',expect='已取消」不允许')
run('测试','示例/中文处理.qm',expect='中文最长匹配')
run('测试','示例/性质测试.qm',expect='1000 组')
run('测试','示例/量纲.qm',expect='约去秒')
run('运行','示例/量纲.qm',expect='37.5米',fmt='1')
run('测试','示例/反例.qm',expect='收缩反例  找零（0元，0元）',fail=True)
with tempfile.TemporaryDirectory(prefix='qimo-signed-') as td:
    d=Path(td)
    def test(src,expect='',fail=False,mode='运行'):
        f=d/'测.qm';f.write_text(src,'utf8')
        return run(mode,f,fail=fail,expect=expect)
    test('单位 米;单位 秒;输出(3米/2秒 + 1米)','不同单位',True)
    test('单位 米;单位 秒;输出(3米/2秒 * 2秒 == 3米)','真')
    test('单位 米;输出(9223372036854775807米*2米)','溢出',True)
    test('单位 米;单位 秒;输出(1米/0秒)','除数为零',True)
    test('令 可变 总=9223372036854775806;遍历 项 在 范围(0,5){总=总+项%3}','加法溢出',True)
    test('令 可变 文="abc";输出(文[4])','越界',True)
    test('输出("已输出");断言 假','已输出',True)
    test('函数 负(数:整数)->整数 保证 结果==0 {返回 数};穷举 负([900])','收缩反例  负（1）',True,'测试')
    test('函数 错(表:列表[整数])->整数 保证 结果==0 {返回 长度(表)};穷举 错([[5,3,4]])','收缩反例',True,'测试')
    test('函数 错(文:文本)->整数 保证 结果==0 {返回 长度(文)};穷举 错(["中文abc"])','收缩反例',True,'测试')
    x=test('结构 数据(说明:文本,个数:整数,标志:布尔);输出(JSON(数据("A\\n<>&\\\"🌊",3,真)))')
    assert json.loads(x)=={'说明':'A\n<>&"🌊','个数':3,'标志':True}
    run('密钥',d/'a')
    run('密钥',d/'b')
    run('密钥',d/'a',fail=True)
    exe=d/'应用.exe';receipt=d/'应用.契单.md'
    run('验收','示例/主程序.qm',exe,'--key',d/'a.key.pem',expect='已交付')
    def verify(key='a',bad=False):
        run('验签',exe,receipt,'--pub',d/(key+'.pub.pem'),fail=bad,expect='' if bad else '验签通过')
    verify()
    verify('b',True)
    raw=receipt.read_bytes()
    receipt.write_bytes(raw.replace('找零'.encode(),'错误'.encode(),1))
    verify(bad=True)
    receipt.write_bytes(raw)
    with exe.open('ab') as f:f.write(b'test')
    run('验签',exe,receipt,'--pub',d/'a.pub.pem',fail=True,expect='摘要不匹配')
    run('验收','示例/主程序.qm',d/'unsigned.exe','--key',d/'bad.key.pem',fail=True)
    assert not (d/'unsigned.exe').exists()
print('PASS',count,'additional checks: code generation, units, shrink, COW, UI library, signing')
