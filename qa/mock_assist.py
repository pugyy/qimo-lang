"""Optional local protocol test with synthetic inputs. No model or network service required."""
import http.server,threading,tempfile,subprocess,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
responses=[]
class Model(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-length'])))
        assert self.path=='/api/generate' and body['model']=='fixture' and '约定 运费' in body['prompt']
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({'response':responses.pop(0)}).encode())
    def log_message(self,*a):pass

with http.server.HTTPServer(('127.0.0.1',11434),Model) as server,tempfile.TemporaryDirectory() as td:
    t=threading.Thread(target=server.serve_forever,daemon=True);t.start()
    try:
        samples=root/'示例'
        src=(samples/'中文规则.qm').read_text('utf8').split('输出')[0]
        responses.extend(['输出("不执行")',src.replace('至 49元','至 50元').replace('满 50元','满 51元'),'```qm\n'+src+'```'])
        for name,fail in [('外部操作',True),('误改',True),('合格',False)]:
            out=Path(td)/(name+'.qm')
            r=subprocess.run([root/'qimo.exe','助写',samples/'免邮需求.txt',samples/'免邮约定.qmc',out,'--本机','fixture'],timeout=15,capture_output=True)
            msg=(r.stdout+r.stderr).decode('utf8')
            assert bool(r.returncode)==fail and out.exists()!=fail,msg
            assert ('E306' if fail else '守约通过') in msg,msg
            print('PASS 助写接口',name)
    finally:
        server.shutdown();t.join()
