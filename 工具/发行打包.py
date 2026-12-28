"""只从 Git 提交与同轮验收产物组装发行附件。需要 Python 3.9+ 和 Git。"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.0.0"
NATIVE = "qimo-native-windows-x64"
PORTABLE = {
    "linux-amd64": "Qimo-Linux-x64",
    "linux-arm64": "Qimo-Linux-arm64",
    "darwin-arm64": "Qimo-macOS-arm64",
    "windows-amd64": "Qimo-Windows-Portable-x64.exe",
}
VSIX = "Qimo-VSCode-" + VERSION + ".vsix"
TOOLS = ("qimo.exe", "qmcc.exe", "契墨工作台.exe")
ZIP_NAMES = {"Qimo-Windows-x64.zip": "", "Qimo-Standalone-Windows-x64.zip": "-Standalone"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encoded(obj):
    return (json.dumps(obj, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode()


def git(*args, data=None):
    return subprocess.check_output(["git", *args], cwd=ROOT, input=data)


def sources(commit):
    # 不读取工作树。即使工作树有本地仓、草稿、未跟踪文件或符号链接，也不会进入发行包。
    tree = git("ls-tree", "-r", "-z", commit)
    items, names = [], set()
    for record in tree.rstrip(b"\0").split(b"\0"):
        head, name = record.split(b"\t", 1)
        mode, kind, oid = head.split()
        path = name.decode()
        require(mode in (b"100644", b"100755") and kind == b"blob", "不能打包链接或子模块 " + path)
        require(all(p and p not in (".", "..") and p == p.rstrip(". ") for p in path.split("/"))
                and not re.search(r'[\x00-\x1f\\:*?"<>|]', path), "非法归档路径 " + path)
        require(path.casefold() not in names, "重名 " + path)
        names.add(path.casefold())
        require(not re.search(r"(^|/)(\.env(?:\.|$)|本地包/|离线包/|node_modules/|\.git/)"
                              r"|\.(exe|dll|wasm|zip|pfx|pem|key|qkey|log|tmp|vsix|pyc)$", path, re.I),
                "不应提交的文件 " + path)
        require(not path.endswith((".qmp", ".qpub")) or path.startswith("packages/"), "私有包 " + path)
        items.append((oid, path))
    # 一次向 Git 读取全部 blob，按协议长度切分，避免检出期间换行和编码转换。
    stream = io.BytesIO(git("cat-file", "--batch", data=b"".join(oid + b"\n" for oid, _ in items)))
    result = {}
    for oid, name in items:
        found, kind, size = stream.readline().split()
        part = stream.read(int(size))
        require(found == oid and kind == b"blob" and len(part) == int(size)
                and stream.read(1) == b"\n", "Git 对象不完整 " + name)
        if name.endswith(".qmp"):
            require(name == "packages/" + sha(part) + ".qmp", "归档与摘要不符 " + name)
        result[name] = part
    require(not stream.read(), "Git 返回多余数据")
    return result


def archive(parts, suffix):
    # 时间和权限与构建主机无关。两个开发包都复读每一项，核实真实解压字节。
    out = io.BytesIO()
    base = "Qimo-" + VERSION + suffix + "/"
    with zipfile.ZipFile(out, "w") as writer:
        for name, data in sorted(parts.items()):
            entry = zipfile.ZipInfo(base + name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(".exe") else 0o100644) << 16
            writer.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(out) as reader:
        require(reader.namelist() == [base + n for n in sorted(parts)], "压缩包目录不一致")
        for name, data in parts.items():
            require(reader.read(base + name) == data, "解压内容不一致 " + name)
    return out.getvalue()


def read(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size, "缺少普通文件 " + path.name)
    return path.read_bytes()


def check_binaries(assets):
    for name, data in assets.items():
        if name.endswith(".exe"):
            pe = int.from_bytes(data[60:64], "little")
            require(data[:2] == b"MZ" and data[pe:pe+6] == b"PE\0\0\x64\x86", "非 Win64 映像 " + name)
        elif "linux-" in name.lower():
            machine = 183 if name.endswith("arm64") else 62
            require(data[:6] == b"\x7fELF\x02\x01" and int.from_bytes(data[18:20], "little") == machine,
                    "ELF 架构错误 " + name)
        elif "macos-" in name.lower():
            require(data[:8] == bytes.fromhex("cffaedfe0c000001"), "非 ARM64 Mach-O " + name)
        elif name.endswith(".wasm"):
            require(data[:8] == b"\0asm\x01\0\0\0", "Wasm 头无效 " + name)


def assemble(src, records, tag, commit, strict):
    native = records / NATIVE
    proof = json.loads(read(native / "ddc.json"))
    require(proof["secondPass"] is True, "缺少第二代自举")
    files = {n: read(native / n) for n in TOOLS}
    require(proof["outputs"] == {n: sha(data) for n, data in files.items()}, "开发工具与自举记录不符")
    for file, label in [("基座.qm", "native"), ("网基.qm", "web")]:
        data = read(native / file)
        require(sha(data) == proof["seed"][label], "运行库与自举记录不符 " + file)
        files["内核/" + file] = data
    lab = files["契墨研习台.html"] = read(native / "契墨研习台.html")
    require(("releases/tag/" + tag.replace("+", "%2B")).encode() in lab, "研习台发布号不符")
    assets = {"Qimo-Lab-Offline.html": lab}
    for target, name in PORTABLE.items():
        directory = records / ("qimo-portable-" + target)
        binary = read(directory / ("qimo.exe" if target.startswith("windows") else "qimo"))
        require(json.loads(read(directory / "ddc.json"))["seed"] == proof["seed"], "工具种子不一致 " + target)
        require(json.loads(read(directory / "differential.json"))["tool"] == sha(binary),
                "差分记录与随行版不符 " + target)
        assets[name] = binary
    for name in ["qimoc.wasm", "qimoc-linux-x64", "qimoc-linux-arm64", "qimoc-macos-arm64", "qimoc-source.json"]:
        assets["Qimo-" + name] = read(native / "core" / name)
    check_binaries({**files, **assets})
    source = json.loads(assets["Qimo-qimoc-source.json"])
    require(source["main"] == "终端入口.qm" and len(source["files"]) > 60, "无效编译器源卷")
    for name, body in source["files"].items():
        expected = (files["内核/网基.qm"] if name == "网基.qm" else
                    '函数 基座（） → 列表[文本] { 返回 [""] }\n'.encode() if name == "基座.qm"
                    else src["内核/" + name])
        require(body.encode() == expected, "源卷来自不同的提交 " + name)
    assets[VSIX] = read(records / "qimo-portable-linux-amd64" / VSIX)
    with zipfile.ZipFile(io.BytesIO(assets[VSIX])) as vs:
        require(vs.testzip() is None and vs.read("extension/LICENSE.txt") == src["LICENSE"]
                and vs.read("extension/package.json") == src["编辑器/VSCode/package.json"], "插件版本或许可不一致")
    if strict:
        for name in (*TOOLS, "契墨研习台.html", VSIX):
            require(sha(files[name] if name in files else assets[name]).encode() in src["docs/验证.md"],
                    "验证记录未更新 " + name)
        require(sha(files["qimo.exe"]).encode() in src["开始使用.txt"], "入门说明摘要未更新")
    require(not set(files).intersection(src), "生成文件不应在源码树中")
    files["编辑器/" + VSIX] = assets[VSIX]
    assets["Qimo-LICENSE.txt"] = b"\n\n".join(src[name] for name in
        ["LICENSE", "NOTICE.md", "第三方/pinyin-data/LICENSE", "portable/THIRD_PARTY.md"])
    for name, suffix in ZIP_NAMES.items():
        parts = {**src, **files}
        if suffix:
            excluded = {".github", ".gitignore", ".gitattributes", "内核", "工具", "编辑器", "研习台", "portable"}
            parts = {n: data for n, data in parts.items() if n.split("/")[0] not in excluded
                     and n not in ("契墨研习台.html", "BUILDING.md")}
            parts["portable/THIRD_PARTY.md"] = src["portable/THIRD_PARTY.md"]
        require(all(n in parts for n in (*TOOLS, "docs/借书.qm", "packages/index.qsig", "packages/qimo.qpub",
                                         "LICENSE", "NOTICE.md", "示例/借墨/契墨.json")), "缺少关键文件")
        assets[name] = archive(parts, suffix)
        print(name, len(parts), "项", len(assets[name]), "字节", sha(assets[name]))

    # 把本轮测量放在单独的验收附件。时间样本随主机而变，程序和开发包不含计时结果。
    reports = {k: json.loads(read(native / (k + ".json"))) for k in
               ["differential", "composition", "ir", "formats", "business", "dictionary"]}
    reports["bench"] = json.loads(read(records / "benchmark" / "bench.json"))
    catalog = json.loads(read(native / "catalog.json"))
    reports["catalog"] = {k: v for k, v in catalog.items() if k != "rows"}
    for key in ("differential", "composition"):
        require(reports[key]["tool"] == sha(files["qimo.exe"]) and
                reports[key]["count"] >= (100000 if strict else 4096), "缺少本轮差分 " + key)
    for key in ("bench", "business", "dictionary"):
        bench = reports[key]
        require(bench["sha256"]["nativeTool"] == sha(files["qimo.exe"]) and bench["ok"] is True
                and bench["thresholdPercent"] == 20, "缺少本轮性能验收 " + key)
    assets["Qimo-verification.json"] = encoded({"schema": "qimo/verification/1", "commit": commit, **reports})
    index = json.loads(src["packages/index.json"])
    require(index["Format"] == 3 and index["revision"] > 0 and index["issuedAt"] < index["expiresAt"],
            "需要带时限的官方索引")
    for package in index["Packages"]:
        require("packages/" + package["BlobSHA"] + ".qmp" in src, "离线包不完整 " + package["Name"])
    info = {
        "schema": "qimo/release/1", "version": VERSION, "tag": tag, "commit": commit,
        "source": "https://github.com/pugyy/qimo-lang/tree/" + commit,
        "index": {"sha256": sha(src["packages/index.json"]), "publicKeySHA256": sha(src["packages/qimo.qpub"]),
                  **{k: index[k] for k in ["revision", "issuedAt", "expiresAt"]}},
        "windows": {n: sha(data) for n, data in sorted(files.items())},
        "assets": {n: {"sha256": sha(data), "bytes": len(data)} for n, data in sorted(assets.items())},
    }
    assets["Qimo-build.json"] = encoded(info)
    assets["Qimo-SHA256.txt"] = "".join(sha(data) + "  " + name + "\n"
                                         for name, data in sorted(assets.items())).encode()
    return assets


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifacts", type=Path, help="同一次 GitHub Actions 验收的制品根目录")
    parser.add_argument("dest", type=Path, help="新建的发行目录")
    parser.add_argument("--tag", help="核对工作流的标签名，同时强制核对文档和十万组差分")
    parser.add_argument("--commit", help="限定检出的完整提交号")
    args = parser.parse_args()
    require(not args.dest.exists(), "请提供新的发行目录")
    commit = git("rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    require(not args.commit or args.commit == commit, "工作流提交与检出不符")
    src = sources(commit)
    match = re.search(r'函数 构建号（） → 文本 \{ 返回 “([0-9]{8})” \}', src["内核/规则前端.qm"].decode())
    require(match, "未找到构建号")
    tag = "v" + VERSION + "+build." + match.group(1)
    require(args.tag is None or args.tag == tag, "标签与工具构建号不符")
    assets = assemble(src, args.artifacts, tag, commit, args.tag is not None)
    args.dest.mkdir()
    for name, data in assets.items():
        dest = args.dest / name
        with dest.open("xb") as handle:
            handle.write(data)
        require(read(dest) == data, "写入后不一致 " + name)
    print(tag, commit, len(assets), "份附件", sha(assets["Qimo-SHA256.txt"]))


if __name__ == "__main__":
    main()
