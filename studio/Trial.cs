using System;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Drawing;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Globalization;

partial class Studio {
    public sealed class Axis { public string Name {get;set;} public string Type {get;set;} public string[] Names {get;set;} }
    public sealed class Rule {
        public int line {get;set;}
        public string[][] bounds {get;set;}
        public string[] example {get;set;}
        public string result {get;set;} public string limits {get;set;}
        public string why {get;set;}
    }
    public sealed class Table {
        public string name {get;set;}
        public string file {get;set;}
        public int cells {get;set;}
        public Axis[] axes {get;set;}
        public Rule[] rows {get;set;}
    }
    Panel trial=new Panel {BackColor=Color.White,AutoScroll=true};
    Panel sheet;
    List<Control> fields=new List<Control>();
    List<Button> cases=new List<Button>();
    Label amount,reason,origin;
    Table table;
    Rule hit;
    bool filling;
    Button Mini(Control parent,string text,int x,int y,int w,EventHandler click){
        var b=new Button{Text=text,Font=Face(14,false),FlatStyle=FlatStyle.Flat,BackColor=pale,ForeColor=green,Cursor=Cursors.Hand};
        b.FlatAppearance.BorderSize=0;b.SetBounds(x,y,w,32);b.Click+=click;parent.Controls.Add(b);return b;
    }
    static void ClearChildren(Control p){while(p.Controls.Count>0)p.Controls[0].Dispose();}
    void HideTrial(){
        if(trial.Visible){
            trial.Hide();resultTitle.Show();input.Show();prompt.Show();output.Show();
            PaintCode();
        }
    }
    void NewMenu(Button b){
        var menu=new ContextMenuStrip();menu.Font=Face(15,false);
        menu.Items.Add("空白源码",null,delegate{if(Discard())SetFile("","");});
        foreach(var key in new[]{"命令行","窗口","判表"}){
            string template=key;
            menu.Items.Add(key+"项目",null,async delegate{
                if(!Discard())return;
                using(var d=new SaveFileDialog{Title="输入一个新的项目目录名称",FileName="我的"+template+"项目",AddExtension=false,CheckFileExists=false}){
                    if(d.ShowDialog()!=DialogResult.OK)return;
                    string name=d.FileName;
                    try{
                        busy=true;editor.ReadOnly=true;foreach(var btn in buttons)btn.Enabled=false;
                        int rc=await Launch(Path.Combine(home,"qimo.exe"),"新建 "+Quoted(name)+(template=="命令行"?"":" "+template),"");
                        if(rc!=0){MessageBox.Show(latest);return;}
                        LoadFile(Path.Combine(name,"主程序.qm"));
                    }catch(Exception ex){MessageBox.Show(ex.Message);}
                    finally{busy=false;editor.ReadOnly=false;foreach(var btn in buttons)btn.Enabled=true;stop.Enabled=false;}
                    if(template=="判表")Start("试判");
                }
            });
        }
        menu.Show(b,0,b.Height);
    }
    // Native dropdowns do not paint their selected item through PrintWindow.
    void DrawMenus(Bitmap bmp,Control p){
        foreach(Control c in p.Controls){
            if(c is ComboBox){
                Point pt=c.PointToScreen(Point.Empty);pt.Offset(-Left+4,-Top+2);
                using(var g=Graphics.FromImage(bmp)){
                    var box=new Rectangle(pt.X,pt.Y,c.Width-28,c.Height-4);
                    g.FillRectangle(Brushes.White,box);
                    TextRenderer.DrawText(g,c.Text,c.Font,box,ink,TextFormatFlags.VerticalCenter|TextFormatFlags.Left|TextFormatFlags.NoPrefix);
                }
            }else DrawMenus(bmp,c);
        }
    }
    void ShowTrial(){
        var tabs=new JavaScriptSerializer().Deserialize<Table[]>(latest);
        if(tabs==null||tabs.Length==0)throw new Exception("当前项目没有判表");
        ClearChildren(trial);trial.AutoScrollPosition=Point.Empty;
        int w=trial.Width-61;
        Caption(trial,"条件试判",20,13,110,36,Face(19,true),ink);
        var select=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Font=Face(15,false)};
        select.SetBounds(135,16,w-115,30);trial.Controls.Add(select);
        foreach(var a in tabs)select.Items.Add(a.name);
        sheet=new Panel{BackColor=Color.White};sheet.SetBounds(20,59,w,200);trial.Controls.Add(sheet);
        resultTitle.Hide();input.Hide();prompt.Hide();output.Hide();trial.Show();trial.BringToFront();
        select.SelectedIndexChanged+=delegate{DrawForm(tabs[select.SelectedIndex]);};
        select.SelectedIndex=0;
    }
    void DrawForm(Table tab){
        table=tab;hit=null;filling=true;
        ClearChildren(sheet);fields.Clear();cases.Clear();
        int w=sheet.Width, y=39;
        Caption(sheet,"✓   "+tab.cells+" 个分区全部覆盖    ·    "+tab.rows.Length+" 条规则互不重叠",0,0,w,30,Face(14,false),green);
        for(int i=0;i<tab.axes.Length;i++){
            Axis a=tab.axes[i];
            int col=i%2, fw=(w-16)/2,x=col*(fw+16);
            Caption(sheet,a.Name+"  /  "+a.Type,x,y,fw,26,Face(13,false),muted);
            Control field;
            if(a.Names!=null){
                var f=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList};
                f.Items.AddRange(a.Names);f.SelectedIndexChanged+=delegate{RefreshTrial();};field=f;
            }else{
                var f=new TextBox{BorderStyle=BorderStyle.FixedSingle};
                f.TextChanged+=delegate{RefreshTrial();};field=f;
            }
            field.Font=Face(17,false);field.ForeColor=ink;
            field.SetBounds(x,y+30,fw,31);fields.Add(field);sheet.Controls.Add(field);
            if(col==1||i==tab.axes.Length-1)y+=79;
        }
        var card=new Panel{BackColor=Color.FromArgb(228,242,234)};card.SetBounds(0,y,w,137);sheet.Controls.Add(card);
        amount=Caption(card,"",16,8,w-32,47,Face(30,true),green);
        reason=Caption(card,"",17,53,w-34,35,Face(16,true),ink);
        origin=Caption(card,"",17,95,w-34,25,Face(13,false),muted);
        y+=151;
        Caption(sheet,"点击规则试填",0,y,w-116,36,Face(14,true),ink);
        Mini(sheet,"反推",w-172,y+1,64,delegate{
            if(hit==null){MessageBox.Show("请先填写有效条件。");return;}
            var s=new StringBuilder();s.AppendLine(table.name+" → "+hit.result);
            foreach(var row in table.rows)if(row.result==hit.result)s.AppendLine("\n"+row.limits+"\n"+row.why+"    第 "+row.line+" 行");
            HideTrial();resultTitle.Text="反推结果    ·    F8 返回试判";output.Text=s.ToString();
        });
        Mini(sheet,"对照旧版",w-100,y+1,100,delegate{CompareFile();});y+=45;
        for(int i=0;i<tab.rows.Length;i++){
            var r=tab.rows[i];int index=i;
            var b=Mini(sheet,"  "+(i+1).ToString("00")+"    "+r.why+"     →   "+r.result,0,y,w,delegate{FillCase(index);});
            b.TextAlign=ContentAlignment.MiddleLeft;b.AutoEllipsis=true;b.UseMnemonic=false;cases.Add(b);y+=38;
        }
        sheet.Height=y+12;
        for(int j=0;j<fields.Count;j++){
            if(tab.axes[j].Names!=null)((ComboBox)fields[j]).SelectedIndex=0;
            else fields[j].Text="0"+(tab.axes[j].Type=="整数"?"":tab.axes[j].Type);
        }
        filling=false;RefreshTrial();
    }
    void FillCase(int index){
        filling=true;
        for(int i=0;i<fields.Count;i++)fields[i].Text=table.rows[index].example[i];
        filling=false;RefreshTrial();
    }
    void RefreshTrial(){
        if(filling||table==null)return;
        var inputValues=new long[fields.Count];
        if(hit!=null && table.file.Equals(Path.GetFileName(file),StringComparison.OrdinalIgnoreCase) && hit.line<=editor.Lines.Length){
            editor.Select(editor.GetFirstCharIndexFromLine(hit.line-1),editor.Lines[hit.line-1].Length);editor.SelectionBackColor=Color.White;editor.Select(editor.SelectionStart,0);
        }
        hit=null;
        for(int i=0;i<cases.Count;i++){cases[i].BackColor=pale;cases[i].ForeColor=ink;}
        for(int i=0;i<fields.Count;i++){
            var a=table.axes[i];string value=fields[i].Text.Trim();
            if(a.Names!=null){inputValues[i]=((ComboBox)fields[i]).SelectedIndex;continue;}
            if(a.Type!="整数" && value.EndsWith(a.Type,StringComparison.Ordinal))value=value.Substring(0,value.Length-a.Type.Length);
            if(!long.TryParse(value,NumberStyles.AllowLeadingSign,CultureInfo.InvariantCulture,out inputValues[i])){
                amount.Text="等待输入";reason.Text="请填写有效的整数"+(a.Type=="整数"?"":"（"+a.Type+"）");origin.Text="";return;
            }
        }
        for(int i=0;i<table.rows.Length;i++){
            var r=table.rows[i];bool match=true;
            for(int j=0;j<inputValues.Length;j++){
                if(inputValues[j]<long.Parse(r.bounds[j][0],CultureInfo.InvariantCulture)||inputValues[j]>long.Parse(r.bounds[j][1],CultureInfo.InvariantCulture)){match=false;break;}
            }
            if(!match)continue;
            cases[i].BackColor=green;cases[i].ForeColor=Color.White;hit=r;
            amount.Text=r.result;reason.Text=r.why;
            origin.Text=table.file+"    ·    第 "+r.line+" 行    /    规则 "+(i+1).ToString("00");
            if(table.file.Equals(Path.GetFileName(file),StringComparison.OrdinalIgnoreCase)&&r.line<=editor.Lines.Length){
                editor.Select(editor.GetFirstCharIndexFromLine(r.line-1),editor.Lines[r.line-1].Length);editor.SelectionBackColor=Color.FromArgb(207,237,222);editor.Select(editor.SelectionStart,0);editor.ScrollToCaret();
            }
            return;
        }
        amount.Text="未命中";reason.Text="请核对输入";origin.Text="";
    }
    string comparePath="",compareName="";
    void CompareFile(){
        if(busy||table==null)return;
        using(var d=new OpenFileDialog{Title="选择旧版判表或入口文件",Filter="契墨源码|*.qm",InitialDirectory=Path.GetDirectoryName(file)}){
            if(d.ShowDialog()!=DialogResult.OK)return;
            comparePath=d.FileName;compareName=table.name;Start("对照");
        }
    }
}
