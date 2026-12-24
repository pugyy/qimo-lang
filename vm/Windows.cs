#if !AOT
#if !PORTABLE
using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Globalization;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using L = System.Collections.Generic.List<object>;
using D = System.Collections.Generic.Dictionary<string, object>;
using System.Drawing;
using System.Windows.Forms;

partial class VM
{
    class Widget
    {
        public object[] Props;
    }

    static int SizeOf(object x, int min)
    {
        long n = (long)x;
        if (n < min || n > 8192)
            throw new Exception("窗口尺寸或坐标超出范围");
        return (int)n;
    }

    class Window : Form
    {
        public Dictionary<string, Control> Widgets = new Dictionary<string, Control>();
        public Exception Failure;
        public Window(string title, int width, int height)
        {
            Text = title;
            ClientSize = new Size(width, height);
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 10);
            BackColor = Color.FromArgb(244, 247, 247);
            AutoScroll = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            MinimumSize = new Size(300, 200);
        }

        public void Safe(Action action)
        {
            try
            {
                action();
            }
            catch (Exception e)
            {
                Failure = e;
                Close();
            }
        }

        public Button Button(string text)
        {
            return new Button
            {
                Text = text,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(12, 101, 96),
                ForeColor = Color.White,
                Cursor = Cursors.Hand,
                Height = 36,
                Width = 92
            };
        }

        public void Add(object[] a, Action<string, string> notify)
        {
            string kind = (string)a[0], id = (string)a[1], text = (string)a[2];
            Control c;
            switch (kind)
            {
                case "按钮":
                    var btn = Button(text);
                    btn.Click += (o, e) => Safe(() => notify(id, "点击"));
                    c = btn;
                    break;
                case "标签":
                    c = new Label
                    {
                        TextAlign = ContentAlignment.MiddleLeft,
                        Text = text,
                        ForeColor = Color.FromArgb(22, 55, 64)
                    };
                    break;
                case "输入框":
                case "多行框":
                case "密码框":
                    var box = new TextBox
                    {
                        Multiline = kind == "多行框",
                        UseSystemPasswordChar = kind == "密码框",
                        Text = text
                    };
                    box.KeyDown += (o, e) =>
                    {
                        if (e.KeyCode == Keys.Enter && !box.Multiline)
                        {
                            e.SuppressKeyPress = true;
                            Safe(() => notify(id, "回车"));
                        }
                    };
                    c = box;
                    break;
                case "复选框":
                    var check = new CheckBox
                    {
                        Text = text
                    };
                    check.Click += (o, e) => Safe(() => notify(id, "切换"));
                    c = check;
                    break;
                case "列表框":
                case "下拉框":
                    ListControl list = kind == "列表框" ? (ListControl)new ListBox
                    {
                        IntegralHeight = false
                    }

                    : new ComboBox
                    {
                        DropDownStyle = ComboBoxStyle.DropDownList
                    };
                    Fill(list, text);
                    list.SelectedValueChanged += (o, e) =>
                    {
                        if (!setting)
                            Safe(() => notify(id, "选中"));
                    };
                    c = list;
                    break;
                case "进度条":
                    c = new ProgressBar
                    {
                        Value = int.Parse(text)
                    };
                    break;
                default:
                    throw new Exception("未知控件类型 " + kind);
            }

            c.SetBounds(SizeOf(a[3], 0), SizeOf(a[4], 0), SizeOf(a[5], 1), SizeOf(a[6], 1));
            c.Name = id;
            if (id == "" || Widgets.ContainsKey(id))
                throw new Exception("控件名为空或重复 " + id);
            Widgets.Add(id, c);
            Controls.Add(c);
        }

        bool setting;
        void Fill(ListControl list, string text)
        {
            setting = true;
            try
            {
                list.DataSource = Lines(text).Cast<string>().ToArray();
                list.SelectedIndex = -1;
            }
            finally
            {
                setting = false;
            }
        }

        public void Set(Control c, string v)
        {
            if (c is ListControl)
                Fill((ListControl)c, v);
            else if (c is ProgressBar)
                ((ProgressBar)c).Value = int.Parse(v);
            else if (c is CheckBox)
                ((CheckBox)c).Checked = v == "真";
            else
                c.Text = v;
        }

        public string Get(Control c)
        {
            if (c is CheckBox)
                return TextOf(((CheckBox)c).Checked);
            if (c is ProgressBar)
                return ((ProgressBar)c).Value.ToString();
            return c.Text;
        }

        static string TextOf(bool v)
        {
            return v ? "真" : "假";
        }
    }

    Window current;
    static bool styled;
    void Panel(Window w, string placeholder, string handler)
    {
        var entry = new TextBox
        {
            Bounds = new Rectangle(24, 32, 385, 36),
            Name = "输入"
        };
        var add = w.Button("新增");
        add.Location = new Point(425, 28);
        add.Name = "新增";
        var list = new ListBox
        {
            Bounds = new Rectangle(24, 88, 493, 258),
            IntegralHeight = false
        };
        var note = new Label
        {
            Bounds = new Rectangle(24, 357, 500, 50)
        };
        var actions = new FlowLayoutPanel
        {
            Bounds = new Rectangle(20, 408, 508, 90)
        };
        w.Controls.AddRange(new Control[] { entry, add, list, note, actions });
        w.Widgets["输入"] = entry;
        w.Widgets["新增"] = add;
        w.Widgets["状态"] = note;
        bool busy = false;
        Action<string> refresh = null;
        refresh = act =>
        {
            if (busy)
                return;
            busy = true;
            try
            {
                int index = list.SelectedIndex;
                object[] r = (object[])Call(defs[handler], new object[] { act, (long)index, entry.Text });
                var titles = (L)r[1];
                var labels = (L)r[2];
                if (titles.Count != labels.Count)
                    throw new Exception("标题与标签数量不一致");
                if (act == "新增")
                    index = titles.Count - 1;
                list.Items.Clear();
                for (int i = 0; i < titles.Count; i++)
                    list.Items.Add("  " + labels[i] + "     " + titles[i]);
                list.SelectedIndex = index >= 0 && index < titles.Count ? index : -1;
                note.Text = (string)r[0] == "" ? placeholder : (string)r[0];
                if (act == "新增" || act == "改名")
                    entry.Clear();
                while (actions.Controls.Count > 0)
                    actions.Controls[0].Dispose();
                foreach (string label in (L)r[3])
                {
                    var btn = w.Button(label);
                    btn.Click += (o, e) => w.Safe(() => refresh(label));
                    actions.Controls.Add(btn);
                }
            }
            finally
            {
                busy = false;
            }
        };
        add.Click += (o, e) => w.Safe(() => refresh("新增"));
        list.SelectedIndexChanged += (o, e) => w.Safe(() => refresh("选中"));
        w.AcceptButton = add;
        w.Shown += (o, e) => w.Safe(() => refresh("刷新"));
    }

    object UI(string k, object[] a)
    {
        if (k == "控件")
            return new Widget
            {
                Props = a
            };
        if (k == "面板")
            return a;
        if (k == "开窗" || k == "原生窗口")
        {
            if (current != null)
                throw new Exception("不能在回调内重复开窗");
            if (!styled)
            {
                Application.EnableVisualStyles();
                styled = true;
            }

            bool panel = k == "开窗";
            using (var w = new Window((string)a[0], panel ? 540 : SizeOf(a[1], 240), panel ? 510 : SizeOf(a[2], 160)))
            {
                current = w;
                try
                {
                    if (panel)
                        Panel(w, (string)a[1], (string)a[2]);
                    else
                    {
                        Action<string, string> send = (id, ev) => Call(defs[(string)a[4]], new object[] { id, ev });
                        foreach (Widget control in (L)a[3])
                            w.Add(control.Props, send);
                        w.Shown += (o, e) => w.Safe(() => send("窗口", "打开"));
                    }

                    string script = Environment.GetEnvironmentVariable("QIMO_GUI_TEST");
                    if (!string.IsNullOrEmpty(script))
                    {
                        w.Opacity = 0;
                        w.ShowInTaskbar = false;
                        w.Shown += (o, e) => w.Safe(() =>
                        {
                            foreach (string step in script.Split('|'))
                            {
                                var parts = step.Split(new[] { '=' }, 2);
                                if (step.StartsWith("?"))
                                {
                                    string name = step.Substring(1);
                                    Console.WriteLine(name + "=" + w.Get(w.Widgets[name]));
                                }
                                else if (parts.Length == 2)
                                    w.Set(w.Widgets[parts[0]], parts[1]);
                                else
                                    ((Button)w.Widgets[step]).PerformClick();
                            }

                            Console.WriteLine("窗体验证 " + w.Text + " " + w.Controls.Count);
                            w.Close();
                        });
                    }

                    Application.Run(w);
                    if (w.Failure != null)
                        throw w.Failure;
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
        {
            current.Close();
            return null;
        }

        Control c;
        if (!current.Widgets.TryGetValue((string)a[0], out c))
            throw new Exception("找不到控件 " + a[0]);
        if (k == "取控件")
            return current.Get(c);
        if (k == "启用控件")
            c.Enabled = (bool)a[1];
        else if (k == "设控件")
            current.Set(c, (string)a[1]);
        else
            throw new Exception("无效窗口操作");
        return null;
    }
}
#endif
#endif

