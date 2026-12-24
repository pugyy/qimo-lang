package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var daily = map[string]string{
	"读工作簿": "回执[列表[列表[文本]]] 文本", "写工作簿": "回执[布尔] 文本 列表[列表[文本]]",
	"合并工作簿": "回执[列表[列表[文本]]] 列表[文本]",
	"分组汇总":  "回执[列表[列表[文本]]] 列表[列表[文本]] 文本 文本 文本 文本 布尔",
	"解析金额":  "回执[整数] 文本", "人民币": "文本 整数", "折后分": "整数 整数 整数", "换算时间": "整数 整数 文本 文本",
	"换算距离": "整数 整数 文本 文本", "日期加天": "整数 整数 整数", "中文日期": "文本 整数",
	"十六编码": "文本 文本", "写字节": "空 文本 文本", "截取": "文本 文本 整数 整数",
	"列目录": "回执[列表[文本]] 文本", "建目录": "回执[文本] 文本", "临时文件": "回执[文本]",
	"改名": "回执[布尔] 文本 文本", "删除文件": "回执[布尔] 文本", "合并路径": "文本 文本 文本",
	"时间戳": "整数", "日期格式": "回执[文本] 整数 文本", "解析日期": "回执[整数] 文本 文本",
	"正则匹配": "回执[布尔] 文本 文本", "正则查找": "回执[列表[文本]] 文本 文本", "正则替换": "回执[文本] 文本 文本 文本",
	"SHA256": "文本 文本", "HMAC256": "文本 文本 文本", "压缩文本": "回执[文本] 文本", "解压文本": "回执[文本] 文本",
	"运行工具": "回执[文本] 文本 列表[文本]",
}
var platformCalls = map[string]string{
	"通道": "回执[通道] 整数", "通道发送": "空 通道 文本", "通道接收": "文本 通道", "关闭通道": "空 通道", "取消": "空 任务组", "内存统计": "字典[整数]", "暂停": "空 整数",
	"控件":   "控件 文本 文本 文本 整数 整数 整数 整数",
	"原生窗口": "空 文本 整数 整数 列表[控件] 回调",
	"取控件":  "文本 文本", "设控件": "空 文本 文本", "启用控件": "空 文本 布尔", "关闭窗口": "空",
	"打开库": "回执[数据库] 文本", "执行SQL": "回执[整数] 数据库 文本 列表[文本]", "查询SQL": "回执[列表[字典[文本]]] 数据库 文本 列表[文本]",
	"关库": "回执[布尔] 数据库", "开始事务": "回执[布尔] 数据库", "提交事务": "回执[布尔] 数据库", "回滚事务": "回执[布尔] 数据库",
	"网页读取": "回执[文本] 文本", "网页提交": "回执[文本] 文本 文本 文本",
	"本机监听": "回执[监听器] 整数", "监听端口": "整数 监听器", "接受连接": "回执[连接] 监听器", "停止监听": "空 监听器",
	"连接到": "回执[连接] 文本 整数", "发送行": "回执[布尔] 连接 文本", "接收行": "回执[文本] 连接", "断开": "空 连接",
}

func init() {
	for k, v := range daily {
		platformCalls[k] = v
	}
	for name := range platformCalls {
		builtins = append(builtins, name)
		builtinHandlers[name] = platformCall
	}
}
func platformCall(b builtinCall) value {
	k := b.t.text
	if b.c.pure && k != "控件" && (daily[k] == "" || effects[k] != 0) {
		b.t.failCode("E303", "纯计算中不能使用「%s」，请放到操作或入口", k)
	}
	ts := strings.Fields(platformCalls[k])
	b.need(len(ts) - 1)
	for j, t := range ts[1:] {
		if t != "回调" {
			b.arg(j, t)
			continue
		}
		a := b.a[j]
		d := b.c.defs[a.t.text]
		if a.kind != "id" || d == nil || d.kind != "操作" || len(d.params) != 2 || d.typ != "空" || d.params[0].typ != "文本" || d.params[1].typ != "文本" {
			a.t.failCode("E100", "窗口需要操作（控件名：文本，事件：文本），无返回值")
		}
	}
	return value{ts[0], "platform"}
}

type moduleFile struct {
	Name, Version, Source, SHA256 string
	Format                        string
}

func validModule(m moduleFile) {
	if m.Format != "" && m.Format != "1.0" {
		problem("不支持的包格式 %s", m.Format)
	}
	if !flat(m.Name) || strings.ContainsAny(m.Name, ".@") || !regexp.MustCompile("^[0-9]+[.][0-9]+[.][0-9]+$").MatchString(m.Version) {
		problem("无效包名或版本")
	}
	if len(m.Source) > 8<<20 || m.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(m.Source))) {
		problem("包摘要不符或代码超过 8 MiB")
	}
	for _, s := range parse(m.Name+".qm", m.Source) {
		switch s.kind {
		case "单位", "结构", "函数", "操作", "令", "枚举", "流程", "判表", "穷举", "穷举分区", "测试":
		case "引入":
			if !strings.HasPrefix(s.id.text, "@") {
				problem("依赖须用 @包名")
			}
		default:
			problem("库中不能含有入口语句")
		}
	}
}
func localPack(a []string) {
	if a[0] == "制包" {
		if len(a) != 4 || !strings.HasSuffix(a[1], ".qm") || !strings.HasSuffix(a[3], ".qmp") {
			problem("制包 库.qm 1.0.0 库.qmp")
		}
		b, e := os.ReadFile(a[1])
		mustOK(e)
		m := moduleFile{strings.TrimSuffix(filepath.Base(a[1]), ".qm"), a[2], string(b), fmt.Sprintf("%x", sha256.Sum256(b)), "1.0"}
		validModule(m)
		data, e := json.MarshalIndent(m, "", "  ")
		mustOK(e)
		writeNew(a[3], data)
		fmt.Println("已制包", m.Name, m.Version, m.SHA256)
		return
	}
	_, p := resolveEntry(a[1])
	if p == nil {
		problem("需要契墨项目目录")
	}
	root := filepath.Join(p.root, "包")
	if a[0] == "列包" {
		files, e := os.ReadDir(root)
		if os.IsNotExist(e) {
			return
		}
		mustOK(e)
		for _, f := range files {
			if !strings.HasSuffix(f.Name(), ".qm") || !f.Type().IsRegular() {
				continue
			}
			b, e := os.ReadFile(filepath.Join(root, f.Name()))
			mustOK(e)
			hash := fmt.Sprintf("%x", sha256.Sum256(b))
			v := "本地"
			meta, e := os.ReadFile(filepath.Join(root, f.Name()+".json"))
			var m moduleFile
			if e == nil && json.Unmarshal(meta, &m) == nil {
				v = m.Version
				if hash != m.SHA256 {
					v += "（已修改）"
				}
			}
			fmt.Println(f.Name(), v, hash)
		}
		return
	}
	if len(a) != 3 {
		problem("装包 项目目录 库.qmp")
	}
	b, e := os.ReadFile(a[2])
	mustOK(e)
	var m moduleFile
	decoder := json.NewDecoder(bytes.NewReader(b))
	decoder.DisallowUnknownFields()
	mustOK(decoder.Decode(&m))
	if !json.Valid(b) {
		problem("包格式无效")
	}
	validModule(m)
	mustOK(os.MkdirAll(root, 0755))
	real, e := filepath.EvalSymlinks(root)
	mustOK(e)
	abs, e := filepath.Abs(root)
	mustOK(e)
	if !strings.EqualFold(real, abs) {
		problem("包目录不能重定向")
	}
	path := filepath.Join(root, m.Name+".qm")
	writeNew(path, []byte(m.Source))
	m.Source = ""
	meta, _ := json.Marshal(m)
	ok := false
	defer func() {
		if !ok {
			os.Remove(path)
		}
	}()
	writeNew(path+".json", meta)
	ok = true
	fmt.Println("已装入", m.Name, m.Version, m.SHA256, "请核对源码、引入后执行 锁定")
}
