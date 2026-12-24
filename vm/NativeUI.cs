#if AOT && NATIVEUI
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using P = System.IntPtr;
using L = System.Collections.Generic.List<object>;

partial class VM
{
    class Desk : IDisposable
    {
        const string dll = "user32.dll";
        [DllImport(dll, CharSet = CharSet.Unicode, SetLastError = true)]
        static extern P CreateWindowExW(int style, string cls, string text, uint flags, int x, int y, int w, int h, P owner, P menu, P module, P data);
        [DllImport(dll)]
        static extern bool DestroyWindow(P h);
        [DllImport(dll)]
        static extern bool ShowWindow(P h, int mode);
        [DllImport(dll)]
        static extern bool EnableWindow(P h, bool enabled);
        [DllImport(dll)]
        static extern bool IsWindow(P h);
        [DllImport(dll)]
        static extern int GetMessageW(out Msg m, P h, int lo, int hi);
        [DllImport(dll)]
        static extern bool TranslateMessage(ref Msg m);
        [DllImport(dll)]
        static extern P DispatchMessageW(ref Msg m);
        [DllImport(dll)]
        static extern P CallWindowProcW(P orig, P h, int m, P w, P l);
        [DllImport(dll)]
        static extern P SetWindowLongPtrW(P h, int n, P v);
        [DllImport(dll, CharSet = CharSet.Unicode)]
        static extern bool SetWindowTextW(P h, string v);
        [DllImport(dll, CharSet = CharSet.Unicode)]
        static extern int GetWindowTextW(P h, StringBuilder s, int n);
        [DllImport(dll)]
        static extern int GetWindowTextLengthW(P h);
        [DllImport(dll)]
        static extern P SendMessageW(P h, int m, P w, P l);
        [DllImport(dll, EntryPoint = "SendMessageW", CharSet = CharSet.Unicode)]
        static extern P SendString(P h, int m, P w, string l);
        [DllImport("gdi32.dll")]
        static extern P GetStockObject(int n);
        [DllImport("comctl32.dll")]
        static extern void InitCommonControls();
        delegate P Proc(P h, int m, P w, P l);
        struct Msg
        {
            public P h;
            public int m;
            public P w, l;
            public int time, x, y, priv;
        }

        class Item
        {
            public P h;
            public string kind;
            public List<string> lines = new List<string>();
        }

        Dictionary<string, Item> items = new Dictionary<string, Item>();
        Dictionary<P, string> names = new Dictionary<P, string>();
        P win, previous;
        Proc handler;
        Exception fault;
        Action<string, string> send;
        string title;
        public Desk(string t, int w, int h, Action<string, string> action)
        {
            title = t;
            send = action;
            InitCommonControls();
            win = CreateWindowExW(0, "STATIC", t, 0x00cf0000, 100, 80, w + 16, h + 40, 0, 0, 0, 0);
            if (win == 0)
                throw new Exception("窗口创建失败");
            handler = OnEvent;
            previous = SetWindowLongPtrW(win, -4, Marshal.GetFunctionPointerForDelegate(handler));
            if (previous == 0)
            {
                DestroyWindow(win);
                throw new Exception("窗口事件绑定失败");
            }
        }

        public void Dispose()
        {
            if (IsWindow(win))
                DestroyWindow(win);
            GC.KeepAlive(handler);
        }

        public void Close()
        {
            DestroyWindow(win);
        }

        P OnEvent(P h, int m, P w, P l)
        {
            try
            {
                if (m == 0x111 && names.TryGetValue(l, out var id))
                {
                    int code = (int)(w.ToInt64() >> 16);
                    string kind = items[id].kind;
                    if (code == 0 && (kind == "按钮" || kind == "复选框"))
                        send(id, kind == "按钮" ? "点击" : "切换");
                    if (code == 1 && (kind == "列表框" || kind == "下拉框"))
                        send(id, "选中");
                    return 0;
                }

                return CallWindowProcW(previous, h, m, w, l);
            }
            catch (Exception ex)
            {
                fault = ex;
                Close();
                return 0;
            }
        }

        public void Add(string k, string id, string label, int x, int y, int w, int h)
        {
            if (items.ContainsKey(id) || id == "")
                throw new Exception("控件名为空或重复 " + id);
            string cls;
            uint s = 0x50010000;
            switch (k)
            {
                case "按钮":
                    cls = "BUTTON";
                    break;
                case "复选框":
                    cls = "BUTTON";
                    s |= 3;
                    break;
                case "标签":
                    cls = "STATIC";
                    s |= 0x200;
                    break;
                case "输入框":
                case "多行框":
                case "密码框":
                    cls = "EDIT";
                    s |= 0x800000u | (k == "多行框" ? 0x201044u : k == "密码框" ? 0xa0u : 0x80u);
                    break;
                case "列表框":
                    cls = "LISTBOX";
                    s |= 0xa00101;
                    break;
                case "下拉框":
                    cls = "COMBOBOX";
                    s |= 0x200003;
                    h += 180;
                    break;
                case "进度条":
                    cls = "msctls_progress32";
                    break;
                default:
                    throw new Exception("未知控件类型 " + k);
            }

            P child = CreateWindowExW(0, cls, label, s, x, y, w, h, win, (P)(100 + items.Count), 0, 0);
            if (child == 0)
                throw new Exception("控件创建失败 " + id);
            items[id] = new Item
            {
                h = child,
                kind = k
            };
            names[child] = id;
            SendMessageW(child, 0x30, GetStockObject(17), 0);
            if (k == "列表框" || k == "下拉框" || k == "进度条")
                Set(id, label);
        }

        public void Enable(string id, bool value)
        {
            EnableWindow(items[id].h, value);
        }

        public int Selected(string id)
        {
            var c = items[id];
            return (int)SendMessageW(c.h, c.kind == "列表框" ? 0x188 : 0x147, 0, 0);
        }

        public void Select(string id, int i)
        {
            SendMessageW(items[id].h, 0x186, i, 0);
        }

        public void Set(string id, string value)
        {
            var c = items[id];
            bool list = c.kind == "列表框";
            if (list || c.kind == "下拉框")
            {
                SendMessageW(c.h, list ? 0x184 : 0x14b, 0, 0);
                c.lines = Lines(value).Cast<string>().ToList();
                foreach (string line in c.lines)
                    SendString(c.h, list ? 0x180 : 0x143, 0, line);
            }
            else if (c.kind == "复选框")
                SendMessageW(c.h, 0xf1, value == "真" ? 1 : 0, 0);
            else if (c.kind == "进度条")
            {
                int n = int.Parse(value);
                if (n < 0 || n > 100)
                    throw new Exception("进度范围 0..100");
                SendMessageW(c.h, 0x402, n, 0);
            }
            else
                SetWindowTextW(c.h, value);
        }

        public string Get(string id)
        {
            var c = items[id];
            if (c.kind == "列表框" || c.kind == "下拉框")
            {
                int i = Selected(id);
                return i < 0 ? "" : c.lines[i];
            }

            if (c.kind == "复选框")
                return SendMessageW(c.h, 0xf0, 0, 0) == 1 ? "真" : "假";
            if (c.kind == "进度条")
                return SendMessageW(c.h, 0x408, 0, 0).ToString();
            var buf = new StringBuilder(GetWindowTextLengthW(c.h) + 1);
            GetWindowTextW(c.h, buf, buf.Capacity);
            return buf.ToString();
        }

        public void Run()
        {
            send("窗口", "打开");
            string script = Environment.GetEnvironmentVariable("QIMO_GUI_TEST");
            if (!string.IsNullOrEmpty(script))
            {
                foreach (var step in script.Split('|'))
                {
                    var pair = step.Split(new[] { '=' }, 2);
                    if (step.StartsWith("?"))
                        Console.WriteLine(step.Substring(1) + "=" + Get(step.Substring(1)));
                    else if (pair.Length == 2)
                        Set(pair[0], pair[1]);
                    else
                        SendMessageW(items[step].h, 0xf5, 0, 0);
                    if (fault != null)
                        throw fault;
                }

                Console.WriteLine("窗体验证 " + title + " " + items.Count);
                return;
            }

            if (!IsWindow(win))
                return;
            ShowWindow(win, 5);
            while (IsWindow(win) && GetMessageW(out var m, 0, 0, 0) > 0)
            {
                if (m.m == 0x100 && m.w == 13 && names.TryGetValue(m.h, out var id) && (items[id].kind == "输入框" || items[id].kind == "密码框"))
                {
                    send(id, "回车");
                    continue;
                }

                TranslateMessage(ref m);
                DispatchMessageW(ref m);
            }

            if (fault != null)
                throw fault;
        }
    }

    Desk current;
    static int SizeOf(object n, int min)
    {
        if ((long)n < min || (long)n > 8192)
            throw new Exception("控件位置或尺寸无效");
        return (int)(long)n;
    }

    object UI(string k, object[] a)
    {
        if (k == "面板" || k == "控件")
            return a;
        if (k == "原生窗口" || k == "开窗")
        {
            if (current != null)
                throw new Exception("不能在回调内重复开窗");
            bool panel = k == "开窗";
            string fn = (string)a[panel ? 2 : 4];
            var actions = new HashSet<string>();
            Action<string, string> send = (id, ev) =>
            {
                if (!panel)
                {
                    Call(defs[fn], new object[] { id, ev });
                    return;
                }

                string act = id == "窗口" ? "刷新" : id == "清单" ? "选中" : id == "输入" ? "新增" : id;
                int index = current.Selected("清单");
                var r = (object[])Call(defs[fn], new object[] { act, (long)index, current.Get("输入") });
                var titles = (L)r[1];
                var tags = (L)r[2];
                if (titles.Count != tags.Count)
                    throw new Exception("标题与标签数量不一致");
                current.Set("清单", string.Join("\n", titles.Select((v, i) => tags[i] + "     " + v)));
                current.Select("清单", act == "新增" ? titles.Count - 1 : index);
                current.Set("状态", (string)r[0] == "" ? (string)a[1] : (string)r[0]);
                if (act == "新增" || act == "改名")
                    current.Set("输入", "");
                foreach (string key in actions)
                    current.Enable(key, false);
                foreach (string key in (L)r[3])
                {
                    if (actions.Add(key))
                    {
                        int n = actions.Count - 1;
                        current.Add("按钮", key, key, 20 + 100 * (n % 5), 410 + 42 * (n / 5), 92, 36);
                    }

                    current.Enable(key, true);
                }
            };
            using (var desk = new Desk((string)a[0], panel ? 540 : SizeOf(a[1], 240), panel ? 510 : SizeOf(a[2], 160), send))
            {
                current = desk;
                try
                {
                    if (panel)
                    {
                        desk.Add("输入框", "输入", "", 24, 32, 385, 36);
                        desk.Add("按钮", "新增", "新增", 425, 28, 92, 36);
                        desk.Add("列表框", "清单", "", 24, 88, 493, 258);
                        desk.Add("标签", "状态", "", 24, 357, 500, 50);
                    }
                    else
                        foreach (object[] p in (L)a[3])
                            desk.Add((string)p[0], (string)p[1], (string)p[2], SizeOf(p[3], 0), SizeOf(p[4], 0), SizeOf(p[5], 1), SizeOf(p[6], 1));
                    desk.Run();
                }
                finally
                {
                    current = null;
                }
            }

            return null;
        }

        if (current == null)
            throw new Exception("需要打开的窗口");
        if (k == "关闭窗口")
            current.Close();
        else if (k == "取控件")
            return current.Get((string)a[0]);
        else if (k == "设控件")
            current.Set((string)a[0], (string)a[1]);
        else if (k == "启用控件")
            current.Enable((string)a[0], (bool)a[1]);
        return null;
    }
}
#endif

