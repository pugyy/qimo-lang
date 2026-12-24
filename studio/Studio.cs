using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
partial class Studio : Form {
    static readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string home = File.Exists(Path.Combine(baseDir,"qimo.exe")) ? baseDir : Path.Combine(baseDir,"V1.0.0");
    static readonly string samples = Path.Combine(home,"示例");
    static readonly Color ink = Color.FromArgb(28,54,47), green = Color.FromArgb(16,101,82), red = Color.FromArgb(180,59,41);
    static readonly Color pale = Color.FromArgb(246,245,239), muted=Color.FromArgb(93,112,102);
    static readonly Encoding utf8 = new UTF8Encoding(false,true);
    static Font Face(int size, bool bold) {return new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);}
    RichTextBox editor = new RichTextBox(), output = new RichTextBox();
    Label title, status, cursor, resultTitle,prompt;
    TextBox input = new TextBox();
    Panel bar = new Panel(), left = new Panel(), right = new Panel();
    string file = "", saved="", latest="";
    bool busy, changing, self;
    List<Button> buttons = new List<Button>();
    Button stop;
    Process process;
    bool stopped;
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, int p, int arg);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    
    [StructLayout(LayoutKind.Sequential)]struct FormatBox {
        public IntPtr hdc,target;
        public int l,t,r,b,pl,pt,pr,pb,first,last;
    }
    [DllImport("user32.dll",EntryPoint="SendMessageW")] static extern IntPtr Render(IntPtr window,int message,IntPtr flag,ref FormatBox p);
    void RenderText(RichTextBox box,Bitmap bitmap) {
        Point origin=box.PointToScreen(Point.Empty);origin.Offset(-Left,-Top);
        using(var g=Graphics.FromImage(bitmap)){
            int k=(int)(1440/g.DpiX);
            IntPtr dc=g.GetHdc();
            var b=new FormatBox{hdc=dc,target=dc,l=origin.X*k,t=origin.Y*k,r=(origin.X+box.Width)*k,b=(origin.Y+box.Height)*k,pr=bitmap.Width*k,pb=bitmap.Height*k,last=-1};
            try{Render(box.Handle,1081,(IntPtr)1,ref b);SendMessage(box.Handle,1081,0,0);}
            finally{g.ReleaseHdc(dc);}
        }
    }
    static Label Caption(Control box,string text,int x,int y,int w,int h,Font font,Color color) {
        var label = new Label {Text=text,Font=font,ForeColor=color,TextAlign=ContentAlignment.MiddleLeft,UseMnemonic=false,AutoEllipsis=true};
        label.SetBounds(x,y,w,h);box.Controls.Add(label);return label;
    }
    Button ActionButton(Control parent,string name,int x,int w,EventHandler fn) {
        var b=new Button {Text=name,Font=Face(14,false),BackColor=Color.White,ForeColor=ink,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
        b.FlatAppearance.BorderSize=0;b.SetBounds(x,15,w,37);b.Click+=fn;parent.Controls.Add(b);buttons.Add(b);return b;
    }
    Studio(string[] args) {
        self=args.Length>0 && args[0]=="--selftest";
        Text="契墨工作台    /    Qimo 1.0.0";
        Font=Face(15,false);BackColor=pale;ForeColor=ink;MinimumSize=new Size(1240,660);
        ClientSize=new Size(1250,770);StartPosition=FormStartPosition.CenterScreen;KeyPreview=true;
        bar.BackColor=Color.White;Controls.Add(bar);
        var seal=Caption(bar,"契",22,13,42,42,Face(25,true),Color.White);seal.BackColor=red;seal.TextAlign=ContentAlignment.MiddleCenter;
        Caption(bar,"契墨",76,12,66,42,Face(23,true),ink);
        var lab=ActionButton(bar,"研习台",131,63,delegate{OpenLab();});
        lab.ForeColor=green;
        var labTip=new ToolTip();labTip.SetToolTip(lab,"离线课程、代码卡片、约定与 AI 助写  Ctrl+L");
        ActionButton(bar,"新建",195,58,delegate(object sender,EventArgs e){NewMenu((Button)sender);});
        ActionButton(bar,"打开",254,58,delegate{Open();});
        ActionButton(bar,"保存",313,58,delegate{Save(false);});
        ActionButton(bar,"另存为",372,78,delegate{Save(true);});
        var examples=ActionButton(bar,"示例 ▾",452,78,delegate(object sender,EventArgs e){Examples((Button)sender);});
        examples.ForeColor=green;
        ActionButton(bar,"检查 F4",525,78,delegate{Start("检查");});
        ActionButton(bar,"测试 F6",605,78,delegate{Start("测试");});
        ActionButton(bar,"契单",684,51,delegate{Start("契单");});
        ActionButton(bar,"构建",736,51,delegate{Start("构建");});
        var run=ActionButton(bar,"▶ 运行 F5",791,103,delegate{Start("运行");});run.BackColor=green;run.ForeColor=Color.White;
        ActionButton(bar,"验收",900,56,delegate{Start("验收");});ActionButton(bar,"推演 F7",960,84,delegate{Start("推演");});ActionButton(bar,"试判 F8",1046,85,delegate{Start("试判");});stop=ActionButton(bar,"停止",1144,65,delegate{Stop();});stop.ForeColor=red;stop.Enabled=false;
        left.BackColor=Color.White;right.BackColor=Color.White;trial.Visible=false;right.Controls.Add(trial);trial.Dock=DockStyle.Fill;Controls.Add(left);Controls.Add(right);
        title=Caption(left,"",19,9,600,35,Face(15,true),green);
        resultTitle=Caption(right,"运行结果",19,9,300,35,Face(15,true),ink);
        foreach(var r in new[]{editor,output}) {
            r.BorderStyle=BorderStyle.None;r.Font=new Font("Microsoft YaHei UI",17,FontStyle.Regular,GraphicsUnit.Pixel);
            r.BackColor=Color.White;r.ForeColor=ink;r.DetectUrls=false;r.WordWrap=false;r.HideSelection=false;
        }
        editor.AcceptsTab=true;editor.WordWrap=false;left.Controls.Add(editor);
        output.ReadOnly=true;output.WordWrap=true;right.Controls.Add(output);
        input.BorderStyle=BorderStyle.FixedSingle;input.Font=Face(14,false);input.Multiline=true;input.ScrollBars=ScrollBars.Vertical;right.Controls.Add(input);
        prompt=Caption(right,"标准输入    ·    运行前填写，每行一项",19,0,350,32,Face(13,false),muted);
        right.Resize+=delegate{prompt.Top=right.Height-124;};
        status=Caption(this,"",21,0,800,36,Face(13,false),muted);
        cursor=Caption(this,"",0,0,220,36,Face(13,false),muted);cursor.TextAlign=ContentAlignment.MiddleRight;
        Resize+=delegate{Arrange();};Arrange();
        editor.TextChanged+=delegate{if(!changing){UpdateTitle();if(trial.Visible&&saved!=editor.Text){HideTrial();resultTitle.Text="已编辑";output.Text="按 F8 重新分析判表。";}}};
        editor.SelectionChanged+=delegate{
            int i=editor.SelectionStart,line=editor.GetLineFromCharIndex(i);
            cursor.Text="行 "+(line+1)+"    列 "+(i-editor.GetFirstCharIndexFromLine(line)+1)+"     UTF-8";};
        editor.KeyDown+=delegate(object sender,KeyEventArgs e){if(e.KeyCode==Keys.Tab&&!e.Shift){e.SuppressKeyPress=true;editor.SelectedText="    ";}};
        KeyDown+=delegate(object sender,KeyEventArgs e){
            if(busy){if(e.KeyCode==Keys.Escape)Stop();return;}
            if(e.Control&&e.KeyCode==Keys.L){e.SuppressKeyPress=true;OpenLab();}
            if(e.Control&&e.KeyCode==Keys.S){e.SuppressKeyPress=true;Save(e.Shift);}
            if(e.Control&&e.KeyCode==Keys.O){e.SuppressKeyPress=true;Open();}
            if(e.KeyCode==Keys.F10){e.SuppressKeyPress=true;DebugHere();}
            if(e.KeyCode==Keys.F9){e.SuppressKeyPress=true;Start("体检");}
            if(e.Control&&e.Shift&&e.KeyCode==Keys.F){e.SuppressKeyPress=true;Start("格式");}
            if(e.KeyCode==Keys.F4&&!e.Alt)Start("检查");
            if(e.KeyCode==Keys.F5)Start("运行");
            if(e.KeyCode==Keys.F6)Start("测试");if(e.KeyCode==Keys.F7)Start("推演");if(e.KeyCode==Keys.F8)Start("试判");};
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(!Discard())e.Cancel=true;else Stop();};
        LoadFile(!self&&args.Length>0?args[0]:Path.Combine(samples,"运费.qm"));
        if(!self&&args.Length==0&&file!="")Shown+=delegate{Start("试判");};
        if(self) Shown+=async delegate{
            try{
                await Execute("试判");if(!trial.Visible)throw new Exception(output.Text);
                fields[0].Text="会员";fields[1].Text="49元";
                if(hit==null||hit.result!="5元")throw new Exception("试判 49 元");
                fields[1].Text="错误";if(hit!=null)throw new Exception("需要清除过期结果");
                fields[1].Text="50元";if(hit==null||hit.result!="0元"||hit.line!=8)throw new Exception("试判 50 元");
                compareName=table.name;comparePath=Path.Combine(samples,"寄单","旧版.qm");
                await Execute("对照");if(!output.Text.Contains("50元 至 79元"))throw new Exception(output.Text);
                await Execute("试判");fields[0].Text="会员";fields[1].Text="50元";
                using(var bmp=new Bitmap(Width,Height)){Refresh(); DrawToBitmap(bmp,new Rectangle(0,0,Width,Height));RenderText(editor,bmp);if(!trial.Visible)RenderText(output,bmp);else DrawMenus(bmp,trial);bmp.Save(args[1]);}
                LoadFile(Path.Combine(samples,"中文规则.qm"));intentFile=Path.Combine(samples,"免邮约定.qmc");await Execute("守约");if(!output.Text.Contains("守约通过"))throw new Exception(output.Text);
                await Execute("严守");if(!output.Text.Contains("严守通过"))throw new Exception(output.Text);
                ruleName="运费";await Execute("生成测试");if(!output.Text.Contains("边界快照"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"流程入门.qm"));await Execute("推演");if(!output.Text.Contains("最短动作序列"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"核价.qm"));await Execute("体检");if(!output.Text.Contains("区间已证 1 条"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"主程序.qm"));
                await Execute("运行");if(!output.Text.Contains("14元"))throw new Exception(output.Text);
                await Execute("测试");if(!output.Text.Contains("5151"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"行笺","行笺.qm"));await Execute("测试");if(!output.Text.Contains("35 对"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"反例.qm"));await Execute("测试");
                if(!output.Text.Contains("反例重放"))throw new Exception(output.Text);
                LoadFile(Path.Combine(samples,"账本","账本.qm"));await Execute("运行");if(!output.Text.Contains("3300分"))throw new Exception(output.Text);
                File.WriteAllText(args[1]+".log","PASS",utf8);
            }catch(Exception ex){File.WriteAllText(args[1]+".log",ex.ToString());Environment.ExitCode=1;}finally{Close();}
        };
    }
    void Arrange(){
        int w=ClientSize.Width,h=ClientSize.Height,x=(int)(w*0.62);
        bar.SetBounds(0,0,w,68);left.SetBounds(18,86,x-26,h-128);right.SetBounds(x+8,86,w-x-26,h-128);
        title.Width=left.Width-38;editor.SetBounds(22,60,left.Width-40,left.Height-78);
        output.SetBounds(21,60,right.Width-40,right.Height-198);
        input.SetBounds(19,right.Height-86,right.Width-38,68);
        status.SetBounds(20,h-40,w-280,36);cursor.SetBounds(w-258,h-40,235,36);
    }
    string intentFile="",ruleName="";
    void OpenLab(){
        try{
            string p=Path.Combine(home,"契墨研习台.html");
            if(!File.Exists(p))throw new Exception("找不到 "+p);
            Process.Start(new ProcessStartInfo(p){UseShellExecute=true});
        }catch(Exception e){MessageBox.Show(this,e.Message,"契墨研习台");}
    }
    void Examples(Button b){
        var menu=new ContextMenuStrip();menu.Font=Face(15,false);
        menu.Items.Add("研习台  ·  离线教程与助写",null,delegate{OpenLab();});
        menu.Items.Add("守约  ·  选择独立约定文件",null,delegate{
            using(var d=new OpenFileDialog{Filter="契墨约定|*.qmc|所有文件|*.*",InitialDirectory=samples}){
                if(d.ShowDialog(this)==DialogResult.OK){intentFile=d.FileName;Start("守约");}
            }
        });
        menu.Items.Add("严守  ·  检查约定是否漏写",null,delegate{
            using(var d=new OpenFileDialog{Filter="契墨约定|*.qmc|所有文件|*.*",InitialDirectory=samples}){
                if(d.ShowDialog(this)==DialogResult.OK){intentFile=d.FileName;Start("严守");}
            }
        });
        menu.Items.Add("生成测试  ·  当前判表",null,delegate{
            Match m=Regex.Match(editor.Text,@"(?m)^\s*(规则|判表)\s+([\p{L}_][\p{L}_0-9]*)");
            if(!m.Success){MessageBox.Show(this,"请先打开包含判表的单文件源码。");return;}
            ruleName=m.Groups[2].Value;Start("生成测试");
        });
        menu.Items.Add(new ToolStripSeparator());
        foreach(string f in Directory.GetFiles(samples,"*.qm",SearchOption.AllDirectories)){
            string path=f;menu.Items.Add(f.Substring(samples.Length+1),null,delegate{if(Discard())LoadFile(path);});
        }
        menu.Show(b,0,b.Height);
    }
    void UpdateTitle(){title.Text=(file==""?"未命名.qm":Path.GetFileName(file))+(saved==editor.Text?"":"   • 已修改");}
    void SetFile(string path,string contents){
        HideTrial();file=path;changing=true;editor.Text=contents;changing=false;saved=editor.Text;UpdateTitle();PaintCode();
        editor.ClearUndo();editor.Select(0,0);editor.ScrollToCaret();status.Text=file==""?"先保存，再运行":file;
        resultTitle.Text="开始编程";output.ForeColor=muted;
        output.Text="F5   运行当前程序\nF6   执行测试和穷举\nF4   检查类型与单位\nF7   推演流程，查看最短路径\nF8   交互试判与变更对照\nF10  从光标行调试\nF9   区间体检    Ctrl+Shift+F   格式预览\n\n示例 → 行笺 → 行笺.qm 可启动本机应用。\n\n点击「契单」查看函数的要求和保证。\n\n「验收」会在测试通过后生成 EXE 和契单。\n\n保存后再编译。可用「另存为」保留原示例。";
    }
    void PaintCode(){
        if(editor.TextLength>60000)return;
        var pos=editor.SelectionStart;var length=editor.SelectionLength;
        SendMessage(editor.Handle,11,0,0);
        try{
            editor.SelectAll();editor.SelectionColor=ink;editor.SelectionBackColor=Color.White;
            foreach(Match m in Regex.Matches(editor.Text,@"[#＃].*|//.*|“[^”\n]*”|""[^""\n]*""|\b(规则|满|未满|超过|至多|则|因|从|中|筛选|按|汇总|降序|升序|反推|穷举分区|并行映射|并行归并|判表|枚举|分辨|任意|据|至|依据|流程|起点|终点|经|接|否则|回执|私有|单位|结构|函数|引入|操作|若|否则|当|令|可变|返回|遍历|在|跳出|继续|要求|保证|穷举|测试|断言|且|或|非|结果)\b|\d+[\p{L}]*")){
                editor.Select(m.Index,m.Length);
                char c=m.Value[0];editor.SelectionColor=("#＃/".IndexOf(c)>=0)?muted:("“\"".IndexOf(c)>=0)?Color.SaddleBrown:Char.IsDigit(c)?Color.RoyalBlue:green;
            }
            editor.Select(pos,length);
        }finally{SendMessage(editor.Handle,11,1,0);editor.Invalidate();}
    }
    bool Discard(){
        if(saved==editor.Text)return true;
        var answer=MessageBox.Show(this,"当前代码尚未保存。需要先保存吗？","契墨",MessageBoxButtons.YesNoCancel);
        return answer==DialogResult.No || (answer==DialogResult.Yes && Save(false));
    }
    void LoadFile(string path){
        try{SetFile(Path.GetFullPath(path),File.ReadAllText(path,utf8));}
        catch(Exception ex){MessageBox.Show("打开失败  "+ex.Message);}
    }
    void Open(){
        if(!Discard())return;using(var d=new OpenFileDialog{Filter="契墨源码|*.qm",InitialDirectory=samples})if(d.ShowDialog()==DialogResult.OK)LoadFile(d.FileName);
    }
    bool Save(bool another){
        try{
            string path=file;
            if(another||file==""){
                using(var d=new SaveFileDialog{DefaultExt="qm",Filter="契墨源码|*.qm",FileName=Path.GetFileName(file)}){
                    if(d.ShowDialog()!=DialogResult.OK)return false;path=d.FileName;
                }
            }
            if(path!=file||saved!=editor.Text){
                if(path==file&&File.Exists(file)&&File.ReadAllText(file,utf8).Replace("\r\n","\n")!=saved.Replace("\r\n","\n")
                    && MessageBox.Show("文件已在外部修改。覆盖磁盘上的新内容吗？","契墨",MessageBoxButtons.YesNo)!=DialogResult.Yes)return false;
                File.WriteAllText(path,editor.Text,utf8);file=path;saved=editor.Text;UpdateTitle();PaintCode();
            }
            status.Text=file;return true;
        }catch(Exception ex){MessageBox.Show("保存失败  "+ex.Message);return false;}
    }
    void Stop(){stopped=true;try{if(process!=null&&!process.HasExited)process.Kill();}catch(Exception){}}
    static string Quoted(string s){return "\""+s+"\"";}
    static async Task<string> ReadOutput(StreamReader reader){
        var buf=new char[4096];var sb=new StringBuilder();int n;
        while((n=await reader.ReadAsync(buf,0,buf.Length).ConfigureAwait(false))>0){if(sb.Length<200000)sb.Append(buf,0,n);}
        if(sb.Length>=200000)sb.Append("\n（仅展示前约 20 万字符）");return sb.ToString();
    }
    async Task<int> Launch(string command,string args,string stdin){
        var pi=new ProcessStartInfo(command,args){UseShellExecute=false,CreateNoWindow=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8,RedirectStandardOutput=true,RedirectStandardError=true,RedirectStandardInput=true,WorkingDirectory=Path.GetDirectoryName(file)};
        using(var p=Process.Start(pi)){
            process=p;
            var stdout=ReadOutput(p.StandardOutput);var stderr=ReadOutput(p.StandardError);
            try{byte[] b=utf8.GetBytes(stdin);await p.StandardInput.BaseStream.WriteAsync(b,0,b.Length);p.StandardInput.Close();}catch(IOException){}
            await Task.Run(()=>p.WaitForExit());latest=(await stdout)+(await stderr);process=null;return p.ExitCode;
        }
    }
    async void Start(string cmd){await Execute(cmd);}
    async Task Execute(string cmd){
        if(busy||!Save(false))return;
        string target="";
        if(cmd=="构建"||cmd=="验收"){
            using(var dialog=new SaveFileDialog{FileName=Path.GetFileNameWithoutExtension(file)+(cmd=="验收"?"-验收":"")+".exe",Filter="Windows 程序|*.exe",DefaultExt="exe"}){
                if(dialog.ShowDialog()!=DialogResult.OK)return;target=dialog.FileName;
            }
        }
        HideTrial();busy=true;stopped=false;editor.ReadOnly=true;foreach(var b in buttons)b.Enabled=false;stop.Enabled=true;
        resultTitle.Text=cmd+"中…";output.Text="";status.Text="正在编译   "+Path.GetFileName(file);
        var timer=Stopwatch.StartNew();
        try{
            string args=cmd+" "+Quoted(file);
            if(cmd=="守约"||cmd=="严守")args+=" "+Quoted(intentFile);
            if(cmd=="生成测试")args+=" "+Quoted(ruleName);
            if(cmd=="试判")args="图谱 "+Quoted(file);
            if(cmd=="对照")args="对照 "+Quoted(comparePath)+" "+Quoted(file)+" "+Quoted(compareName);
            if(cmd=="运行"){target=Path.Combine(Path.GetTempPath(),"qimo-"+Guid.NewGuid()+".exe");args="构建 "+Quoted(file);}
            if(target!="")args+=" "+Quoted(target);
            int rc=await Launch(Path.Combine(home,"qimo.exe"),args,"");
            if(cmd=="运行"&&rc==0&&!stopped){status.Text="程序运行中，按 Esc 停止";rc=await Launch(target,"",input.Text+"\n");}
            if(IsDisposed)return;
            bool ok=rc==0&&!stopped;
            resultTitle.Text=cmd+(stopped?"已停止":ok?"完成":"失败");
            output.ForeColor=ok?ink:red;output.Text=latest==""?(ok?"程序已结束，没有输出。":"程序已停止。"):latest;
            if(cmd=="格式"&&ok){resultTitle.Text="格式预览";if(!latest.Contains("仅展示前约 20 万字符")&&MessageBox.Show("把预览应用到编辑区？按 Ctrl+S 才会写回格式化结果。","契墨",MessageBoxButtons.YesNo)==DialogResult.Yes){editor.Text=latest;PaintCode();}}
            if(cmd=="试判"&&ok){output.Text="";ShowTrial();}
            status.Text=resultTitle.Text+"    "+timer.ElapsedMilliseconds+" ms    "+file;
            var match=Regex.Match(latest,@"(?m)^([^:\r\n]+\.qm):(\d+):\d+");
            if(!ok&&match.Success&&match.Groups[1].Value==Path.GetFileName(file)){
                int i=int.Parse(match.Groups[2].Value)-1;if(i>=0&&i<editor.Lines.Length){
                    editor.Select(editor.GetFirstCharIndexFromLine(i),editor.Lines[i].Length);editor.ScrollToCaret();
                }
            }
        }catch(Exception ex){if(!IsDisposed){output.Text=ex.Message;resultTitle.Text="运行异常";}}
        finally{
            if(cmd=="运行")try{File.Delete(target);}catch(IOException){}
            busy=false;if(!IsDisposed){editor.ReadOnly=false;foreach(var b in buttons)b.Enabled=true;stop.Enabled=false;}
        }
    }
    [STAThread]static void Main(string[] args){SetProcessDPIAware();Application.EnableVisualStyles();Application.Run(new Studio(args));}
}



