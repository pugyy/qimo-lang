using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Threading.Tasks;

partial class Studio
{
    async void DebugHere()
    {
        if (busy || !Save(false))
            return;
        int line = editor.GetLineFromCharIndex(editor.SelectionStart) + 1;
        string path = Path.Combine(Path.GetTempPath(), "qimo-debug-" + Guid.NewGuid() + ".exe");
        string stopAt = Path.GetFileName(file) + ":" + line;
        busy = true;
        editor.ReadOnly = true;
        foreach (var item in buttons)
            item.Enabled = false;
        try
        {
            status.Text = "准备调试  " + stopAt;
            if (await Launch(Path.Combine(home, "qimo.exe"), "构建 " + Quoted(file) + " " + Quoted(path), "") != 0)
            {
                resultTitle.Text = "调试前检查失败";
                output.Text = latest;
                return;
            }

            using (var dialog = new Form
            {
                Text = "契墨  /  断点调试    " + stopAt,
                Size = new Size(850, 505),
                MinimumSize = new Size(700, 340),
                StartPosition = FormStartPosition.CenterParent,
                Font = Face(14, false)
            }

            )
            using (var child = new Process())
            {
                var log = new RichTextBox
                {
                    Dock = DockStyle.Fill,
                    ReadOnly = true,
                    BackColor = Color.FromArgb(23, 45, 44),
                    ForeColor = Color.White,
                    Font = Face(16, false),
                    BorderStyle = BorderStyle.None
                };
                var bar = new FlowLayoutPanel
                {
                    Dock = DockStyle.Top,
                    Height = 47,
                    BackColor = pale
                };
                var input = new TextBox
                {
                    Dock = DockStyle.Bottom,
                    Font = Face(16, false)
                };
                dialog.Controls.Add(log);
                dialog.Controls.Add(bar);
                dialog.Controls.Add(input);
                Action<string> send = text =>
                {
                    try
                    {
                        if (!child.HasExited)
                        {
                            byte[] data = Encoding.UTF8.GetBytes(text + "\n");
                            child.StandardInput.BaseStream.Write(data, 0, data.Length);
                            child.StandardInput.BaseStream.Flush();
                        }
                    }
                    catch (Exception ex)
                    {
                        log.AppendText(ex.Message + "\n");
                    }
                };
                foreach (var pair in new[]
                {
                    "继续 c",
                    "步入 s",
                    "下一步 n",
                    "跳出 o",
                    "变量 p",
                    "调用栈 bt",
                    "结束 q"
                }

                )
                {
                    var words = pair.Split(' ');
                    var btn = new Button
                    {
                        Text = words[0],
                        Width = 92,
                        Height = 34,
                        FlatStyle = FlatStyle.Flat,
                        BackColor = green,
                        ForeColor = Color.White
                    };
                    btn.Click += (o, e) => send(words[1]);
                    bar.Controls.Add(btn);
                }

                input.KeyDown += (o, e) =>
                {
                    if (e.KeyCode == Keys.Enter)
                    {
                        e.SuppressKeyPress = true;
                        send(input.Text);
                        input.Clear();
                    }
                };
                var pi = new ProcessStartInfo(path)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardInput = true,
                    RedirectStandardError = true,
                    RedirectStandardOutput = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8,
                    WorkingDirectory = Path.GetDirectoryName(file)
                };
                pi.EnvironmentVariables["QIMO_DEBUG"] = stopAt;
                child.StartInfo = pi;
                child.SynchronizingObject = dialog;
                DataReceivedEventHandler show = (o, e) =>
                {
                    if (e.Data != null && !log.IsDisposed)
                    {
                        if (log.TextLength > 120000)
                            log.Clear();
                        log.AppendText(e.Data + "\n");
                        log.ScrollToCaret();
                    }
                };
                child.OutputDataReceived += show;
                child.ErrorDataReceived += show;
                child.EnableRaisingEvents = true;
                child.Exited += (o, e) =>
                {
                    if (!dialog.IsDisposed)
                    {
                        bar.Enabled = false;
                        input.Enabled = false;
                        dialog.Text = "调试结束   " + stopAt + "    退出码 " + child.ExitCode;
                    }
                };
                dialog.Shown += (o, e) =>
                {
                    log.AppendText("目标  " + stopAt + "\n下方可输入命令，例如  b 12  或  p 变量名\n");
                    child.Start();
                    child.BeginOutputReadLine();
                    child.BeginErrorReadLine();
                };
                dialog.FormClosing += (o, e) =>
                {
                    try
                    {
                        if (!child.HasExited)
                        {
                            child.Kill();
                            child.WaitForExit(1500);
                        }
                    }
                    catch (Exception)
                    {
                    }
                };
                dialog.ShowDialog(this);
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "调试");
        }
        finally
        {
            try
            {
                File.Delete(path);
            }
            catch (IOException)
            {
            }

            busy = false;
            editor.ReadOnly = false;
            foreach (var item in buttons)
                item.Enabled = true;
            status.Text = file;
            editor.Focus();
        }
    }
}
