#if EMIT
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Linq;

partial class VM
{
    sealed class Generator
    {
        StringBuilder output = new StringBuilder(), fields = new StringBuilder();
        int serial;
        Dictionary<string, string> root = new Dictionary<string, string>(), env;
        Dictionary<string, string> methods = new Dictionary<string, string>();
        HashSet<string> mutable = new HashSet<string>();
        List<string> loops = new List<string>();
        string Next()
        {
            return "v" + (++serial);
        }

        string Declare(string key)
        {
            return env[key] = Next();
        }

        string Q(string s)
        {
            return s == null ? "null" : Quote(s).Replace("\u0085", "\\u0085");
        }

        string ArrayOf(Array a)
        {
            if (a == null)
                return "null";
            string type = a.GetType().ToString().Replace("System.String", "string").Replace("System.Int64", "long").Replace("System.Int32", "int");
            return "new " + type + "{" + string.Join(",", a.Cast<object>().Select(x => x is Array ? ArrayOf((Array)x) : x is string ? Q((string)x) : x.ToString() + (x is long ? "L" : ""))) + "}";
        }

        void Line(string s)
        {
            output.AppendLine(s);
        }

        string Type(string s)
        {
            return s == "整数" ? "long" : s == "布尔" ? "bool" : s == "小数" ? "double" : s == "文本" ? "string" : "object";
        }

        string As(string t, string v)
        {
            return "((" + Type(t) + ")(" + v + "))";
        }

        string Args(X[] a)
        {
            return string.Join(",", a.Select(x => Expr(x)));
        }

        string Values(X[] a)
        {
            return "new object[]{" + Args(a) + "}";
        }

        string Located(string code,X x){return "Located("+code+",ref at,"+Q(x.Loc)+")";}
        string Expr(X x, bool borrow = false)
        {
            string k = x.Name, t = x.T;
            var a = x.A;
            switch (x.Op)
            {
                case 1:
                    return "Number(" + ((long)x.Literal).ToString() + "L)";
                case 2:
                    return k + "D";
                case 3:
                    return Q(k);
                case 4:
                    if (k == "真" || k == "假" || k == "空")
                        return k == "真" ? "true" : k == "假" ? "false" : "(object)null";
                    string id = env[k];
                    return mutable.Contains(id) && !borrow ? "CopyValue(" + id + ")" : id;
                case 5:
                    return "With(" + Expr(a[0]) + "," + Q(t) + ")";
                case 6:
                    if (k == "~" || k == "!" || k == "非")
                        return "(" + (k == "~" ? "~" : "!") + Expr(a[0]) + ")";
                    if (t == "整数")
                        return "checked(-(" + Expr(a[0]) + "))";
                    return As(t, "Binary(\"-\",0L," + Expr(a[0]) + "," + Q(t) + ")");
                case 7:
                case 13:
                {
                    string l=Expr(a[0]),r=Located(Expr(a[1]),x);
                    if (k == "且" || k == "或")
                        return "(" + l + (k == "且" ? "&&" : "||") + r + ")";
                    if (a[0].T == "整数" && a[1].T == "整数" && k != "/")
                    {
                        if (k == "<<" || k == ">>")
                            return "Bits(" + l + "," + r + "," + Q(k) + ")";
                        if (k != "%")
                            return (x.Op == 13 ? "unchecked" : "checked") + "(" + l + " " + k + " " + r + ")";
                    }

                    if (k == "+" && t == "文本")
                        return "(" + l + "+" + r + ")";
                    return As(t, "Binary(" + Q(k) + "," + l + "," + r + "," + Q(t) + ")");
                }

                case 9:
                case 15:
                    return "new L(" + Values(a) + ")";
                case 10:
                    return As(t, "((D)" + Expr(a[0]) + ")[" + Q(k) + "]");
                case 11:
                    return As(t, "IndexNative(" + Expr(a[0], true) + "," + Located(Expr(a[1]),x) + ")");
                case 8:
                case 12:
                case 14:
                    if (methods.ContainsKey(k))
                        return As(t, methods[k] + "(" + Args(a) + ")");
                    if (defs.ContainsKey(k))
                        return As(t, "Call(defs[" + Q(k) + "]," + Values(a) + "," + (x.Op == 12 ? "true" : "false") + ")");
                    if (k == "取值")
                        return As(t, "FetchNative(" + Expr(a[0], true) + "," + Expr(a[1]) + "," + Expr(a[2]) + ")");
                    if (k == "文本")
                        return "Text(" + Expr(a[0], true) + ")";
                    if (k == "长度")
                        return "LengthNative(" + Expr(a[0], true) + ")";
                    if (k == "整数")
                        return "Integer(" + Located(Expr(a[0]),x) + ")";
                    if (k == "置" || k == "追加" || k == "记入")
                        return "Mutate(" + Q(k) + "," + env[a[0].Name] + "," + Expr(a[1]) + "," + (a.Length == 3 ? Expr(a[2]) : "null") + ")";
                    string field = Next();
                    fields.AppendLine("static readonly X " + field + "=new X{Name=" + Q(k) + ",T=" + Q(t) + ",A=new X[]{new X{T=" + Q(a.Length > 0 ? a[0].T : "") + "}}};");
                    string av = string.Join(",", a.Select((z, j) => Expr(z, j == 0 && (k == "长度" || k == "取值" || k == "键集" || k == "输出" || k == "文本" || k == "JSON"))));
                    return As(t, "Builtin(" + field + "," + Located("new object[]{" + av + "}",x)+")");
                default:
                    throw new Exception("表达式 " + x.Op);
            }
        }

        void Block(S[] body)
        {
            var old = env;
            env = new Dictionary<string, string>(old);
            Line("{");
            foreach (S s in body)
                Statement(s, false);
            Line("}");
            env = old;
        }

        void Statement(S s, bool global)
        {
            var x = s.E;
            string name = s.Name, id, expr;
            Line("at=" + Q(s.Loc) + ";CheckCancellation();");
            switch (s.Op)
            {
                case 20:
                    expr = Expr(x);
                    id = Declare(name);
                    if (global)
                        fields.AppendLine("static " + Type(x.T) + " " + id + ";");
                    if (s.Mut && (x.T.StartsWith("列表[") || x.T.StartsWith("字典[")))
                    {
                        mutable.Add(id);
                        expr = "CopyValue(" + expr + ")";
                    }

                    Line((global ? "" : Type(x.T) + " ") + id + "=" + expr + ";");
                    break;
                case 21:
                    id = env[name];
                    expr = Expr(x);
                    Line(id + "=" + (mutable.Contains(id) ? "CopyValue(" + expr + ")" : expr) + ";");
                    break;
                case 22:
                    if ((x.Op == 8 || x.Op == 14) && x.Name == "追加" && x.A[0].T != "列表[文本]")
                    {
                        Line("((L)" + env[x.A[0].Name] + ").Add(" + Expr(x.A[1]) + ");");
                        break;
                    }

                    if ((x.Op == 8 || x.Op == 14) && x.Name == "记入")
                    {
                        Line("((D)" + env[x.A[0].Name] + ")[" + Expr(x.A[1]) + "]=" + Expr(x.A[2]) + ";");
                        break;
                    }

                    Line("_=" + Expr(x) + ";");
                    break;
                case 23:
                    Line("if(" + Expr(x) + ")");
                    Block(s.Body);
                    if (s.Alt.Length != 0)
                    {
                        Line("else");
                        Block(s.Alt);
                    }

                    break;
                case 24:
                    Line("res=" + Expr(x) + ";goto done;");
                    break;
                case 25:
                case 26:
                {
                    if (s.Op == 25 && x.Op == 8 && x.Name == "范围" && x.T == "列表[整数]" && s.Body.Length == 1)
                    {
                        var stmt = s.Body[0];
                        var e = stmt.E;
                        if (stmt.Op == 21 && stmt.Name != s.Name && e.Op == 7 && e.T == "文本" && e.Name == "+" && e.A[0].Op == 4 && e.A[0].Name == stmt.Name && e.A[1].Op == 3)
                        {
                            string buffer = Next(), i = Next(), end = Next(), target = env[stmt.Name];
                            Line("var " + buffer + "=new System.Text.StringBuilder(" + target + ");for(long " + i + "=" + Expr(x.A[0]) + "," + end + "=" + Expr(x.A[1]) + ";" + i + "<" + end + ";" + i + "++){CheckCancellation();" + buffer + ".Append(" + Expr(e.A[1]) + ");}" + target + "=" + buffer + ".ToString();");
                            break;
                        }
                    }

                    string label = Next();
                    loops.Add(label);
                    var old = env;
                    env = new Dictionary<string, string>(old);
                    if (s.Op == 26)
                        Line("while(" + Expr(x) + "){CheckCancellation();");
                    else
                    {
                        id = Next();
                        if (x.Op == 8 && x.Name == "范围")
                        {
                            string v = Next(), end = Next();
                            if (x.T == "列表[整数]")
                                Line("for(long " + id + "=" + Expr(x.A[0]) + "," + end + "=" + Expr(x.A[1]) + ";" + id + "<" + end + ";" + id + "++){CheckCancellation();");
                            else
                                Line("foreach(var " + v + " in NativeRange(" + Args(x.A) + ")){CheckCancellation();" + Type(Inner(x.T)) + " " + id + "=" + As(Inner(x.T), v) + ";");
                        }
                        else
                        {
                            string v = Next(), ty = x.T == "文本" ? "文本" : Inner(x.T);
                            Line("foreach(var " + v + " in Sequence(" + Expr(x) + ")){CheckCancellation();" + Type(ty) + " " + id + "=" + As(ty, v) + ";");
                        }

                        env[name] = id;
                    }

                    Block(s.Body);
                    Line("next" + label + ":;}exit" + label + ":;");
                    env = old;
                    loops.RemoveAt(loops.Count - 1);
                    break;
                }

                case 27:
                case 28:
                    Line("goto " + (s.Op == 27 ? "exit" : "next") + loops[loops.Count - (name == "" ? 1 : int.Parse(name))] + ";");
                    break;
                case 29:
                    Line("if(!(" + Expr(x) + "))throw new Exception(\"断言失败\");");
                    break;
                case 30:
                case 37:
                {
                    string rep = Next();
                    Line("var " + rep + "=(Reply)" + Expr(x) + ";");
                    var outer = env;
                    env = new Dictionary<string, string>(outer);
                    if (s.Op == 30)
                    {
                        Line("if(" + rep + ".Error!=null){var " + Declare(s.Err) + "=" + rep + ".Error;");
                        Block(s.Alt);
                        Line("}");
                        env = outer;
                    }
                    else
                        Line("if(" + rep + ".Error!=null)throw new Exception(" + rep + ".Error+\" [E302]\");");
                    string ty = Inner(x.T);
                    id = Declare(name);
                    Line(Type(ty) + " " + id + "=" + As(ty, rep + ".Value") + ";");
                    if (s.Op == 37)
                    {
                        Line("try");
                        Block(s.Body);
                        Line("finally{Close((IDisposable)" + id + ");}");
                        env = outer;
                    }

                    break;
                }

                case 31:
                    id = Next();
                    Line("var " + id + "=Text(" + Expr(x) + ");");
                    foreach (var arm in s.Body)
                    {
                        Line("if(" + id + "==" + Q(arm.Name) + ")");
                        Block(arm.Body);
                        Line("else");
                    }

                    Line("throw new Exception(\"分辨未命中\");");
                    break;
                case 32:
                    Line("Console.WriteLine(" + Q(s.Err) + ");");
                    break;
                case 38:
                {
                    var outer = env;
                    env = new Dictionary<string, string>(outer);
                    id = Declare(name);
                    var prev = Next();
                    Line("var " + prev + "=group;var " + id + "=group=new Group{Source=CancellationTokenSource.CreateLinkedTokenSource(cancel,CancellationToken.None)};try{try");
                    Block(s.Body);
                    Line("catch{group.Stop();group.Join();throw;}}finally{var failure=group.Join();group.Source.Dispose();group=" + prev + ";if(failure!=null)throw failure;}");
                    env = outer;
                    break;
                }

                case 39:
                    expr = Values(x.A);
                    id = Declare(name);
                    Line("var " + id + "=group.Launch(defs[" + Q(x.Name) + "]," + expr + ");");
                    break;
                default:
                    throw new Exception("语句 " + s.Op);
            }
        }

        void Method(S d)
        {
            env = new Dictionary<string, string>(root);
            string fn = methods[d.Name], ty = Type(d.T);
            var param = d.Keys.Select((k, i) => Type(d.Types[i]) + " " + Declare(k)).ToArray();
            Line(ty + " " + fn + "(" + string.Join(",", param) + "){string at=" + Q(d.Loc) + "; if(depth>=160)throw new Fault(at+\"  调用过深\");depth++;try{if(depth>24)StackCheck(at);" + ty + " res=default(" + ty + ");");
            string context = "Args(defs[" + Q(d.Name) + "],new object[]{" + string.Join(",", d.Keys.Select(k => env[k])) + "})";
            foreach (var pre in d.Pre)
                Line("if(!(" + Expr(pre) + "))throw new Fault(" + Q(pre.Loc + "  " + d.Name + " 未满足要求  ") + "+" + context + "+\" [E301]\");");
            Block(d.Body);
            Line("done:;");
            if (d.Post.Length > 0)
            {
                string rt = d.T;
                if (rt.StartsWith("回执["))
                {
                    rt = Inner(rt);
                    Line("if(((Reply)res).Error!=null)return res;" + Type(rt) + " result=" + As(rt, "((Reply)res).Value") + ";");
                }
                else
                    Line("var result=res;");
                env["结果"] = "result";
                foreach (var p in d.Post)
                    Line("if(!(" + Expr(p) + "))throw new Fault(" + Q(p.Loc + "  " + d.Name + " 未满足保证  ") + "+" + context + "+\" 结果=\"+Text(result)+\" [E301]\");");
            }

            Line("return res;}catch(Exception err){throw Error(at,err);}finally{depth--;}}");
        }

        public void Write(S[] globals, S[] program, int perms, byte[] data, string license, string path)
        {
            Line("#pragma warning disable\nusing System;\nusing System.Threading;\nusing System.Collections.Generic;\nusing D=System.Collections.Generic.Dictionary<string,object>;\nusing L=System.Collections.Generic.List<object>;\npartial class VM { int depth; void StartNative(){Policy(" + perms + ");string at=\"入口\";try{");
            if (data.Length > 0)
                Line("if(args.Length==1&&args[0]==\"--qimo-licenses\"){Console.WriteLine(" + Q(license) + ");return;}LoadWords(Convert.FromBase64String(" + Q(Convert.ToBase64String(data)) + "));");
            foreach (var d in defs.Values)
            {
                if (d.Op == 40 || d.Op == 41)
                    methods[d.Name] = Next();
                Line("defs.Add(" + Q(d.Name) + ",new S{Op=" + d.Op + ",Name=" + Q(d.Name) + ",T=" + Q(d.T) + ",Keys=" + ArrayOf(d.Keys) + ",Types=" + ArrayOf(d.Types) + ",Options=" + ArrayOf(d.Options) + ",Ends=" + ArrayOf(d.Ends) + ",Edges=" + ArrayOf(d.Edges) + ",Names=" + ArrayOf(d.Names) + ",Cuts=" + ArrayOf(d.Cuts) + ",Grid=" + ArrayOf(d.Grid) + ",Why=" + ArrayOf(d.Why) + ",Out=" + ArrayOf(d.Out) + "});");
            }

            env = root;
            foreach (var g in globals)
                Statement(g, true);
            Block(program);
            Line("}catch(Exception err){throw Error(at,err);}}");
            Line("object InvokeNative(string name,object[] p){switch(name){");
            foreach (var pair in methods)
                Line("case " + Q(pair.Key) + ":return " + pair.Value + "(" + string.Join(",", defs[pair.Key].Types.Select((t, i) => As(t, "p[" + i + "]"))) + ");");
            Line("default:throw new Exception(name);}}");
            foreach (var pair in methods)
                Method(defs[pair.Key]);
            Line(fields.ToString());
            Line("}");
            File.WriteAllText(path, output.ToString(), new UTF8Encoding(false));
        }
    }
}
#endif

