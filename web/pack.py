"""Build a single offline page, including Go support code and the wasm frontend."""
from pathlib import Path as P
import html, sys, gzip, base64, json
d=P(__file__).resolve().parent
root=d.parent
def read(x):return x.read_text('utf-8-sig')
samples=[
 dict(file='运费.qm',label='规则与反例',title='会员刚好满 50 元，要收运费吗？',lesson='改一个门槛，检查哪笔订单会多付 5 元。',task='在守约页模拟误改，再比较整张判表，最后用重置恢复。',src=read(root/'示例/中文规则.qm'),contract=read(root/'示例/免邮约定.qmc'),request=read(root/'示例/免邮需求.txt')),
 dict(file='找零.qm',label='函数与保证',title='收了 50 元，应该找多少？',lesson='让程序自己核对收款、找零和应付是否相等。',task='把返回表达式改成 付款 - 应付 + 1元，再运行。保证会拦截错误。',src=read(root/'示例/主程序.qm').split('穷举')[0]),
 dict(file='速度.qm',label='量纲与百分比',title='跑完 300 公里，平均时速是多少？',lesson='让编译器推导单位，并检查单位错位。',task='改成 300公里 + 2小时，点击检查。再把加号还原为除号。',src='单位 公里\n单位 小时\n单位 元\n\n令 距离 = 300公里\n令 用时 = 2小时\n令 营业额 = 1.25万元\n令 增幅 = 12.5%\n\n输出（距离 ÷ 用时）\n输出（营业额，增幅）\n\n测试 “展开万元” { 断言 营业额 == 12500元 }'),
 dict(file='日期.qm',label='日期与中文',title='闰年里的二月有几天？',lesson='日期字面量在编译期校验。',task='改成 2027年2月29日，看看编译器会如何提示。',src='令 交付日 = 2028年2月29日\n输出（中文日期（交付日））\n测试 “闰日” { 断言 中文日期（交付日） == “2028年2月29日” }'),
 dict(file='折扣.qm',label='判断与测试',title='一件商品能便宜多少？',lesson='从一个小函数开始，试试给它加一组新的边界测试。',task='把门槛改成 101 元后执行测试。为什么 100 元的订单不通过？',src='单位 元\n\n函数 优惠（原价：元） → 元 {\n    若 原价 ≥ 100元 { 返回 10元 }\n    返回 0元\n}\n\n输出（优惠（100元））\n测试 “优惠门槛” {\n    断言 优惠（99元） == 0元\n    断言 优惠（100元） == 10元\n}')]
samples.append(dict(file='借书.qm',label='借书与契约',title='书架上有 10 册书，可以借出 11 册吗？',lesson='要求检查借书数量，保证检查借出后的库存。',task='先借 3 册，再试试 10 册和 11 册。哪一次会触发「要求」？',src=read(root/'docs/借书.qm')))
go=P(sys.argv[1])
credits=read(go/'LICENSE')+'\n\npinyin-data\n'+read(root/'compiler/pinyin/LICENSE')
src=read(d/'shell.html').replace('__TERMS__',html.escape(read(root/'LICENSE'))).replace('__CREDITS__',html.escape(credits)).replace('__JS__',read(d/'lab.js')).replace('__SAMPLES__',json.dumps(samples,ensure_ascii=False).replace('</','<\\/')).replace('__GORUNTIME__',read(go/'lib/wasm/wasm_exec.js')).replace('__WASM__',base64.b64encode(gzip.compress(P(sys.argv[2]).read_bytes(),compresslevel=7,mtime=0)).decode())
(root/'契墨研习台.html').write_text(src,'utf8')
(d/'Go-LICENSE.txt').write_text(read(go/'LICENSE'),'utf8')
