using System;
using System.IO;
using System.Text;
using System.Linq;
using System.IO.Compression;
using System.Xml;
using System.Xml.Linq;
using System.Globalization;
using System.Collections.Generic;
using L=System.Collections.Generic.List<object>;

partial class VM {
    static readonly CultureInfo BookCulture=CultureInfo.InvariantCulture;
    const int MaxCells=250000;
    const int MaxRows=50000;
    const int MaxCols=1024;
    const string MainNS="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const string RelNS="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const string PackageNS="http://schemas.openxmlformats.org/package/2006/relationships";
    static void BookCheck(bool test,string reason){ if(!test)throw new Exception(reason); }

    static long Money(string input){
        string s=input.Trim();
        if(s.StartsWith("￥")||s.StartsWith("¥"))s=s.Substring(1);
        if(s.EndsWith("元"))s=s.Substring(0,s.Length-1);
        decimal value;
        if(!decimal.TryParse(s,NumberStyles.AllowLeadingSign|NumberStyles.AllowDecimalPoint,BookCulture,out value)||
           s.Length>25||s.IndexOf('.')>=0&&s.Length-s.IndexOf('.')>3)throw new Exception("金额应精确到分，请检查 "+input);
        return checked((long)(value*100m));
    }
    static long Discount(long cents,long ratio){
        BookCheck(ratio>=0&&ratio<=10000,"折扣基点应在 0 至 10000 之间");
        return (long)decimal.Round((decimal)cents*ratio/10000m,0,MidpointRounding.AwayFromZero);
    }
    static long ConvertScale(string k,long n,string from,string to){
        string[] u=k=="换算时间"?new[]{"毫秒","秒","分钟","小时","天"}:new[]{"毫米","厘米","米","公里","千米"};
        long[] m=k=="换算时间"?new long[]{1,1000,60000,3600000,86400000}:new long[]{1,10,1000,1000000,1000000};
        int i=Array.IndexOf(u,from),j=Array.IndexOf(u,to);
        BookCheck(i>=0&&j>=0,"无法换算这两个单位");
        decimal v=(decimal)n*m[i];
        BookCheck(v%m[j]==0,"换算结果不是整数，请选用更小单位");
        return checked((long)(v/m[j]));
    }
    static L Summarize(object[] a){
        L rows=(L)a[0];
        BookCheck(rows.Count>0,"缺少表头");
        var header=((L)rows[0]).Cast<string>().ToList();
        BookCheck(header.Distinct(StringComparer.Ordinal).Count()==header.Count,"表头重复");
        int filter=header.IndexOf((string)a[1]),group=header.IndexOf((string)a[3]),amount=header.IndexOf((string)a[4]);
        bool test=(string)a[1]!="";
        BookCheck((!test||filter>=0)&&group>=0&&amount>=0,"表头中找不到筛选、分组或金额列");
        var totals=new Dictionary<string,long[]>(StringComparer.Ordinal);
        for(int j=1;j<rows.Count;j++){
            var r=(L)rows[j];
            BookCheck(r.Count==header.Count,"第 "+(j+1)+" 行列数不符");
            if(test&&(string)r[filter]!=(string)a[2])continue;
            string name=(string)r[group];
            if(!totals.ContainsKey(name))totals.Add(name,new long[2]);
            var entry=totals[name];
            try{entry[0]++;entry[1]=checked(entry[1]+Money((string)r[amount]));}
            catch(Exception e){throw new Exception("第 "+(j+1)+" 行 "+e.Message);}
        }
        L result=new L{new L{a[3],"笔数","合计（元）","平均（元）"}};
        var ordered=(bool)a[5]?totals.OrderByDescending(x=>x.Value[1]):totals.OrderBy(x=>x.Value[1]);
        foreach(var x in ordered.ThenBy(x=>x.Key,StringComparer.Ordinal)){
            decimal sum=x.Value[1]/100m;
            result.Add(new L{x.Key,x.Value[0].ToString(BookCulture),sum.ToString("0.00",BookCulture),
                decimal.Round(sum/x.Value[0],2,MidpointRounding.AwayFromZero).ToString("0.00",BookCulture)});
        }
        return result;
    }
    static L MergeBooks(L paths){
        BookCheck(paths.Count>0&&paths.Count<=100,"一次合并 1 至 100 本工作簿");
        var result=new L();int count=0;long chars=0;
        foreach(string p in paths){
            L table=ReadWorkbook(p);
            BookCheck(table.Count>0,p+" 没有表头");
            int start=0;
            if(result.Count>0){
                BookCheck(((L)result[0]).SequenceEqual((L)table[0]),p+" 表头不同");start=1;
            }
            for(int i=start;i<table.Count;i++){
                count+=((L)table[i]).Count;
                foreach(string cell in (L)table[i])chars+=cell.Length;
                BookCheck(result.Count<MaxRows&&count<=MaxCells&&chars<=16000000,"合并超出容量");
                result.Add(table[i]);
            }
        }
        return result;
    }
    static string ColName(int n){
        string s="";
        for(n++;n>0;n=(n-1)/26)s=(char)('A'+(n-1)%26)+s;
        return s;
    }
    static int ColIndex(string s){
        int n=0,j=0;
        while(j<s.Length&&s[j]>='A'&&s[j]<='Z')n=checked(n*26+s[j++]-64);
        BookCheck(n>0&&n<=MaxCols&&j<s.Length,"列地址无效或过宽");
        return n-1;
    }
    static XDocument Part(ZipArchive book,string key){
        var e=book.GetEntry(key);
        BookCheck(e!=null&&e.Length<=16*1024*1024,"缺少或过大的工作簿部件 "+key);
        var settings=new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=16000000};
        using(var s=e.Open())using(var xml=XmlReader.Create(s,settings))return XDocument.Load(xml);
    }
    static string CellText(XElement value,XNamespace ns){
        if(value==null)return "";
        return string.Concat(value.Descendants(ns+"t").Where(t=>t.Parent.Name==ns+"r"||t.Parent==value).Select(t=>t.Value));
    }
    static L ReadWorkbook(string path){
        using(var stream=File.OpenRead(path)){
            BookCheck(stream.Length<=32*1024*1024,"工作簿超过 32 MiB");
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)){
                XNamespace ns=MainNS;
                var sheets=Part(zip,"xl/workbook.xml").Descendants(ns+"sheet").FirstOrDefault();
                BookCheck(sheets!=null,"没有工作表");
                string id=(string)sheets.Attribute(XName.Get("id",RelNS));
                var rel=Part(zip,"xl/_rels/workbook.xml.rels").Descendants(XName.Get("Relationship",PackageNS)).Single(x=>(string)x.Attribute("Id")==id);
                string target=(string)rel.Attribute("Target");
                BookCheck(target!=null&&rel.Attribute("TargetMode")==null&&!target.Contains("..")&&!target.Contains(":"),"不支持外部工作表");
                target=target.StartsWith("/")?target.Substring(1):"xl/"+target;
                var strings=new List<string>();
                if(zip.GetEntry("xl/sharedStrings.xml")!=null)
                    foreach(var x in Part(zip,"xl/sharedStrings.xml").Descendants(ns+"si"))strings.Add(CellText(x,ns));
                var data=Part(zip,target).Descendants(ns+"sheetData").Single();
                var rows=new L();int width=0,last=0;long chars=0;
                foreach(var element in data.Elements(ns+"row")){
                    var row=new L();
                    int line=(int?)element.Attribute("r")??last+1;
                    BookCheck(line>last&&line<=MaxRows,"行号重复或超出上限");
                    for(int gap=last+1;gap<line;gap++)rows.Add(new L());
                    last=line;
                    foreach(var cell in element.Elements(ns+"c")){
                        string addr=(string)cell.Attribute("r");
                        int col=addr==null?row.Count:ColIndex(addr);
                        BookCheck(col>=row.Count&&col<MaxCols,"列重复或超出上限");
                        width=Math.Max(width,col+1);
                        BookCheck(line*width<=MaxCells,"工作表过大");
                        while(row.Count<col)row.Add("");
                        string type=(string)cell.Attribute("t")??"n";
                        BookCheck(cell.Element(ns+"f")==null&&type!="e","请先将公式或错误单元格转为值 "+addr);
                        string v=(string)cell.Element(ns+"v")??"";
                        if(type=="s")v=strings[int.Parse(v,BookCulture)];
                        else if(type=="inlineStr")v=CellText(cell.Element(ns+"is"),ns);
                        else if(type=="b")v=v=="1"?"真":"假";
                        else BookCheck(type=="n"||type=="str"||type=="d","不支持的单元格类型 "+type);
                        chars+=v.Length;BookCheck(chars<=16000000,"表格字符过多");row.Add(v);
                    }
                    rows.Add(row);
                }
                BookCheck(rows.Count*width<=MaxCells,"工作表过大");
                foreach(L row in rows)while(row.Count<width)row.Add("");
                return rows;
            }
        }
    }
    static void WritePart(ZipArchive zip,string name,XElement doc){
        using(var s=zip.CreateEntry(name).Open())doc.Save(s,SaveOptions.DisableFormatting);
    }
    static bool WriteWorkbook(string path,L rows){
        BookCheck(rows.Count>0&&rows.Count<=MaxRows,"工作表行数无效");
        XNamespace ns=MainNS,r=RelNS,p=PackageNS,c="http://schemas.openxmlformats.org/package/2006/content-types";
        var data=new XElement(ns+"sheetData");
        int width=((L)rows[0]).Count;
        BookCheck(width>0&&width<=MaxCols&&rows.Count*width<=MaxCells,"工作表列数或容量超限");
        int chars=0;
        for(int i=0;i<rows.Count;i++){
            var row=new XElement(ns+"row",new XAttribute("r",i+1));data.Add(row);
            var values=(L)rows[i];BookCheck(values.Count==width,"工作表每行需要相同列数");
            for(int j=0;j<width;j++){
                string value=(string)values[j];
                BookCheck(value.Length<=32767&&(chars+=value.Length)<=16000000,"单元格内容过长");
                row.Add(new XElement(ns+"c",new XAttribute("r",ColName(j)+(i+1)),new XAttribute("t","inlineStr"),
                    new XElement(ns+"is",new XElement(ns+"t",new XAttribute(XNamespace.Xml+"space","preserve"),value))));
            }
        }
        // All cells, including user text beginning with '=', are literal strings.
        using(var sheet=new MemoryStream()){
            new XElement(ns+"worksheet",data).Save(sheet,SaveOptions.DisableFormatting);
            BookCheck(sheet.Length<=16000000,"工作表内容过大");
            using(var buffer=new MemoryStream()){
                using(var zip=new ZipArchive(buffer,ZipArchiveMode.Create,true)){
                    WritePart(zip,"[Content_Types].xml",new XElement(c+"Types",
                        new XElement(c+"Default",new XAttribute("Extension","rels"),new XAttribute("ContentType","application/vnd.openxmlformats-package.relationships+xml")),
                        new XElement(c+"Default",new XAttribute("Extension","xml"),new XAttribute("ContentType","application/xml")),
                        new XElement(c+"Override",new XAttribute("PartName","/xl/workbook.xml"),new XAttribute("ContentType","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")),
                        new XElement(c+"Override",new XAttribute("PartName","/xl/worksheets/sheet1.xml"),new XAttribute("ContentType","application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"))));
                    WritePart(zip,"_rels/.rels",new XElement(p+"Relationships",new XElement(p+"Relationship",new XAttribute("Id","rId1"),new XAttribute("Type",RelNS+"/officeDocument"),new XAttribute("Target","xl/workbook.xml"))));
                    WritePart(zip,"xl/workbook.xml",new XElement(ns+"workbook",new XAttribute(XNamespace.Xmlns+"r",RelNS),
                        new XElement(ns+"sheets",new XElement(ns+"sheet",new XAttribute("name","契墨"),new XAttribute("sheetId",1),new XAttribute(r+"id","rId1")))));
                    WritePart(zip,"xl/_rels/workbook.xml.rels",new XElement(p+"Relationships",new XElement(p+"Relationship",new XAttribute("Id","rId1"),new XAttribute("Type",RelNS+"/worksheet"),new XAttribute("Target","worksheets/sheet1.xml"))));
                    using(var part=zip.CreateEntry("xl/worksheets/sheet1.xml").Open())sheet.WriteTo(part);
                }
                using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write))buffer.WriteTo(output);
            }
        }
        return true;
    }
}
