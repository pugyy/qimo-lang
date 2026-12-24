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

partial class VM
{
    static readonly string[] capNames =
    {
        "文件",
        "网络",
        "数据库",
        "窗口",
        "进程",
        "删除",
        "时钟",
        "终端"
    };
    static readonly string[] groups =
    {
        "试读 试存 试建 数据目录 读取 写入 存在 列目录 建目录 临时文件 改名 写字节 读工作簿 写工作簿 合并工作簿 打开库 删除文件",
        "网页读取 网页提交 本机监听 监听端口 接受连接 停止监听 连接到 发送行 接收行 断开",
        "打开库 执行SQL 查询SQL 关库 开始事务 提交事务 回滚事务",
        "开窗 原生窗口 取控件 设控件 启用控件 关闭窗口",
        "运行工具",
        "删除文件",
        "当前时间 计时 时间戳 暂停",
        "输入 输出 参数"
    };
    static readonly Dictionary<string, int> effectBits = new Dictionary<string, int>();
    static int grants;
    static void Policy(int declared)
    {
        if ((declared & ~255) != 0)
            throw new Fault("权限位无效 [E501]");
        for (int j = 0; j < groups.Length; j++)
            foreach (var key in groups[j].Split(' '))
            {
                int prev;
                effectBits.TryGetValue(key, out prev);
                effectBits[key] = prev | (1 << j);
            }

        string allow = Environment.GetEnvironmentVariable("QIMO_ALLOW");
        int mask = allow == null ? 255 : 0;
        if (allow != null && allow != "无")
            foreach (string word in allow.Split(new[] { ',', '，', '、' }, StringSplitOptions.RemoveEmptyEntries))
            {
                int ix = Array.IndexOf(capNames, word.Trim());
                if (ix < 0)
                    throw new Fault("未知权限 " + word + " [E305]");
                mask |= 1 << ix;
            }

        grants = declared & mask;
        if ((declared & ~mask) != 0)
            throw new Fault("启动前拒绝权限 " + string.Join("、", capNames.Where((name, i) => (declared & ~mask & (1 << i)) != 0)) + " [E305]");
    }

    static void Demand(string k)
    {
        int mask;
        if (effectBits.TryGetValue(k, out mask) && (grants & mask) != mask)
            throw new Fault("未获授权 " + k + " [E305]");
    }
#if PORTABLE
 object UI(string name,object[] values){if(name=="面板")return values;throw new Fault("此宿主不支持 Windows 窗口 [E501]");}
#endif
}
