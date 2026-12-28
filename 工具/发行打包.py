"""只从 Git 提交与同轮验收产物组装发行附件。需要 Python 3.9+ 和 Git。"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import posixpath
from urllib.parse import quote, unquote, urlsplit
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


LINK = re.compile(r'\]\(([^)\s]+)(?:\s+["\'][^"\']+["\'])?\)')


def doc_links(parts, src, commit):
    """校对本地 Markdown 链接。精简包省略的源码和工具链接到本次提交。"""
    def directories(items):
        return {folder for key in items for folder in parents(key)}

    def parents(key):
        while "/" in key:
            key = key.rsplit("/", 1)[0]
            yield key

    local = directories(parts)
    source = directories(src)
    rewrites = 0
    checked = 0
    titles = {}

    def resolve(m):
        nonlocal rewrites, checked
        address = m.group(1)
        if address.startswith(("https://", "http://", "mailto:")):
            return m[0]
        url = urlsplit(address)
        require(not url.scheme and not url.netloc, "文档中的链接协议无效 " + origin)
        dest = posixpath.normpath(posixpath.join(posixpath.dirname(origin), unquote(url.path))) if url.path else origin
        require(dest in src or dest in source, "失效链接 " + origin + " " + address)
        if url.fragment and dest.endswith(".md") and dest in src:
            if dest not in titles:
                headings = re.findall(r"(?m)^#+[ \t]+([^\n]+)", src[dest].decode())
                titles[dest] = {re.sub(r"[^\w \-\u3000]", "", title.lower()).replace(" ", "-") for title in headings}
            require(unquote(url.fragment).lower() in titles[dest], "失效小节 " + origin + " " + address)
        checked += 1
        if dest in parts or dest in local:
            return m[0]
        rewrites += 1
        kind = "blob" if dest in src else "tree"
        link = "https://github.com/pugyy/qimo-lang/" + kind + "/" + commit + "/" + quote(dest)
        if url.fragment:
            link += "#" + quote(unquote(url.fragment))
        return m[0].replace(address, link, 1)

    for origin in parts:
        if origin.endswith(".md"):
            parts[origin] = LINK.sub(resolve, parts[origin].decode()).encode()
    print("文档链接", checked, "指向固定提交", rewrites)


def source_archive(src, files, data):
    # 校对传递引入集。漏掉未运行样本的模块或者塞入无关源码也须拒绝。
    source = json.loads(data)
    require(set(source) == {"main", "files", "locks"} and source["main"] == "终端入口.qm"
            and source["locks"] == {} and len(source["files"]) > 60, "无效编译器源卷")
    todo, reached = [source["main"]], set()
    while todo:
        name = todo.pop()
        if name in reached:
            continue
        reached.add(name)
        value = source["files"].get(name)
        require(isinstance(value, str), "缺少源卷模块 " + name)
        expected = (files["内核/网基.qm"] if name == "网基.qm" else
                    '函数 基座（） → 列表[文本] { 返回 [""] }\n'.encode() if name == "基座.qm"
                    else src["内核/" + name])
        require(value.encode() == expected, "源卷来自不同的提交 " + name)
        todo.extend(re.findall(r'(?m)^[ \t]*引入\s+[“"]([^”"]+)[”"]', value))
    require(reached == set(source["files"]), "编译器源卷有多余文件")


def compare_catalog(catalog):
    # 回收量随运行库而变。单独保留该项观测；仍完整比较计算输出、权限与模块摘要。
    rows, stats = [], []
    for row in catalog["rows"]:
        if row["source"] == "示例/回收压力.qm" and row["entry"] == "main":
            require(re.fullmatch(r"[0-9]+ [0-9]+ [0-9]+", row["heap"]), "堆统计无效")
            stats.append(row["heap"])
            row = {k: v for k, v in row.items() if k != "heap"}
        rows.append(row)
    require(len(stats) == 1, "缺少唯一的回收压力入口")
    return {**catalog, "rows": rows}, stats[0]


def terminal_samples(terminal, ran):
    samples = terminal["samples"]
    flow = samples["controlFlow"]
    require(flow["executed"] == ran, "分辨样例执行平台不符")
    require(set(flow["images"]) == set(terminal["targets"]), "分辨样例目标不全")
    for digest in [flow[k] for k in ("sourceSHA256", "irSHA256", "wasmSHA256", "stdoutSHA256")] + list(flow["images"].values()):
        require(re.fullmatch(r"[0-9a-f]{64}", digest), "分辨样例摘要无效")
    return {**samples, "controlFlow": {k: v for k, v in flow.items() if k != "executed"}}


BENCH_SUITES = (("bench", "工具/基准", 11, 3),
                ("business", "工具/基准/业务", 11, 4),
                ("dictionary", "工具/基准/字典", 7, 9))


def validate_benchmarks(src, reports, native_sha):
    """从原始纳秒数重算中位数和回退率。三个套件须用同一套编译工具。"""
    engines = {"native", "baseline", "go", "qvm"}
    qvm = reports["differential"]["qvm"]
    require(re.fullmatch(r"[0-9a-f]{64}", qvm) and qvm == reports["composition"]["qvm"],
            "两套差分使用的 QVM 不一致")
    machine = None
    rows = []
    for key, folder, samples, count in BENCH_SUITES:
        table = reports[key]
        suite = src[folder + "/bench.json"]
        plan = json.loads(suite)
        require(plan["schema"] == "qimo/bench-suite/1" and plan["source"] == "同轮.qm"
                and plan["reference"] == "reference.go" and len(plan["cases"]) == count,
                "基准计划与发布配置不符 " + key)
        require(table["schema"] == "qimo/bench/1" and table["unit"] == "ns" and table["warmups"] == 1
                and table["arch"] == "x64" and table["platform"] == "win32"
                and table["ok"] is True and table["thresholdPercent"] == 20 and len(table["cases"]) == count,
                "缺少本轮性能验收 " + key)
        host = (table["cpu"].strip(), table["go"])
        require(host[0] and host[1].startswith("go version go") and (machine is None or machine == host),
                "基准宿主或 Go 版本不一致 " + key)
        machine = host
        h = table["sha256"]
        require(h["nativeTool"] == native_sha and h["qvmTool"] == qvm
                and h["baselineTool"] == "12646702694e84b2caaa86adb772e8bf15dd10a2859afc958f2e58e5b28b523e"
                and h["suite"] == sha(suite) and h["source"] == sha(src[folder + "/同轮.qm"])
                and h["reference"] == sha(src[folder + "/reference.go"])
                and all(re.fullmatch(r"[0-9a-f]{64}", h[name + "Exe"]) for name in engines),
                "基准工具、输入清单或参考程序与提交不符 " + key)
        for case, trial in zip(table["cases"], plan["cases"]):
            title = trial["name"]
            require({k: case[k] for k in ("name", "args", "expected")} == trial,
                    "基准输入、次序或校验值不符 " + title)
            readings = case["raw"]
            require(set(readings) == engines and all(isinstance(series, list) and
                    len(series) in (samples, samples * 3) and all(type(v) is int and 0 < v < 2**53 for v in series)
                    for series in readings.values()), "性能样本缺失或取值无效 " + title)
            initial = {k: sorted(v[:samples])[samples // 2] for k, v in readings.items()}
            extra = initial["native"] > initial["baseline"] * 1.2
            rounds = samples * (3 if extra else 1)
            require(all(len(v) == rounds for v in readings.values()), "基准追加样本与首轮结果不符 " + title)
            med = {k: sorted(v)[rounds // 2] for k, v in readings.items()}
            change = (med["native"] / med["baseline"] - 1) * 100
            require(med == case["median"] and type(case["changePercent"]) in (float, int)
                    and abs(change - case["changePercent"]) < 1e-9,
                    "中位数或回退率与原始样本不符 " + title)
            require(case["ok"] is True and med["native"] * 100 <= med["baseline"] * 120,
                    "相对历史原生中位数回退超过 20% " + title)
            rows.append((title, med, change, rounds))
    return rows


def validate_reports(src, records, proof, reports, catalog, assets):
    native = records / NATIVE
    for name in ("registry", "box", "review"):
        reports[name] = json.loads(read(native / (name + ".json")))
    reports["bootstrap"] = proof
    reports["terminal"] = json.loads(read(native / "terminal.json"))
    flow = json.loads(read(native / "value-flow.json"))
    require(flow["schema"] == "qimo/value-check/1" and flow["entries"] == len(catalog["rows"]) and
            flow["negative"] >= 13 and flow["samples"] >= 5 and
            re.fullmatch(r"[0-9a-f]{64}", flow["compiler"]["irSHA256"]) and
            flow["compiler"]["stats"]["functions"] >= 400 and flow["compiler"]["stats"]["instructions"] >= 100000,
            "缺少入口及编译器自身的值流验收")
    for check in (flow, flow["compiler"]):
        require(re.fullmatch(r"[0-9a-f]{64}", check["sha256"]) and
                all(check["stats"][key] > 0 for key in ("stackPhis", "slotPhis", "integerOps", "directCalls")),
                "值流报告没有覆盖关键分支")
    reports["valueFlow"] = flow
    escapes = json.loads(read(native / "escape.json"))
    require(escapes["schema"] == "qimo/escape-check/1" and re.fullmatch(r"[0-9a-f]{64}", escapes["sha256"]) and
            escapes["catalog"]["entries"] == len(catalog["rows"]) and
            0 < escapes["catalog"]["local"] < escapes["catalog"]["sites"] and
            all(s["functions"] > 0 and s["local"] + s["mayEscape"] == s["sites"] for s in
                (escapes["sample"], escapes["tests"], escapes["catalog"])), "逃逸分析报告缺失或统计不一致")
    reports["escape"] = escapes
    checks = json.loads(read(native / "static-proof.json"))
    require(checks["schema"] == "qimo/proof-check/1" and checks["cases"] >= 70 and
            0 < checks["provenCases"] < checks["cases"] and checks["formulas"] >= 284 and
            0 < checks["proven"] == checks["valid"] < checks["formulas"] and
            checks["inputs"] >= 20070 and 0 < checks["counterexamples"] < checks["inputs"] and
            all(re.fullmatch(r"[0-9a-f]{64}", checks[key]) for key in
                ("sourceSHA256", "modelSHA256", "resultSHA256")), "静态保证或独立枚举不完整")
    reports["staticProof"] = checks
    randomized = json.loads(read(native / "contracts.json"))
    n = reports["differential"]["count"]
    require(randomized["schema"] == "qimo/contract-diff/1" and randomized["count"] == n and
            randomized["seed"] == 20261228 and randomized["start"] == 0 and randomized["batch"] == 96 and
            randomized["tool"] == reports["differential"]["tool"] and randomized["domainSize"] == 343 and
            randomized["piped"] == n // 13 * 4 + min(4, n % 13) and
            n <= randomized["returns"] <= n * 343 and 0 < randomized["branched"] < n and
            0 < randomized["proven"] <= randomized["valid"] < n and
            0 < randomized["overflow"] < randomized["failed"] + randomized["overflow"] <= randomized["returns"] and
            all(re.fullmatch(r"[0-9a-f]{64}", randomized[key]) for key in
                ("sourceSHA256", "modelSHA256", "resultSHA256")), "随机保证枚举或工具身份不符")
    reports["contracts"] = randomized
    interpreter = json.loads(read(native / "reference.json"))
    require(interpreter["schema"] == "qimo/reference/1" and interpreter["seed"] == 20261228 and
            interpreter["count"] == interpreter["generated"] == n and interpreter["entries"] == 22 and
            interpreter["tests"] == 3 and interpreter["checks"] == 64 and
            interpreter["tool"] == reports["differential"]["tool"] and
            interpreter["targets"] == ["windows-x64", "WASI"] and
            interpreter["aborts"] == {"E301": 4, "E110": 3} and
            min(interpreter["success"], interpreter["direct"], interpreter["propagated"]) > 0 and
            sum(interpreter[k] for k in ("success", "direct", "propagated")) == n and
            all(re.fullmatch(r"[0-9a-f]{64}", interpreter[k]) for k in ("sourceSHA256", "resultSHA256")),
            "源码参照执行范围不完整")
    reports["reference"] = interpreter
    imprint = json.loads(read(native / "imprint.json"))
    require(imprint["schema"] == "qimo/imprint/1" and imprint["tool"] == interpreter["tool"] and
            imprint["builds"] == 9 and imprint["rejections"] == 8 and set(imprint["digests"]) == {"借期", "寄费"} and
            all(set(table) == {"wasm", "dll", "exe"} and all(re.fullmatch(r"[0-9a-f]{64}", digest)
                for digest in table.values()) for table in imprint["digests"].values()) and
            len({digest for table in imprint["digests"].values() for digest in table.values()}) == 6,
            "刻印验收记录不完整")
    reports["imprint"] = imprint
    require(reports["registry"]["indexSHA256"] == sha(src["packages/index.json"]) and
            reports["registry"]["publicSHA256"] == sha(src["packages/qimo.qpub"]),
            "官方仓库与本次互验的内容不符")
    require(proof["host"] == "win32-x64" and proof["seed"]["qmcc"] == proof["outputs"]["qmcc.exe"],
            "预期在 Windows x64 完成开发工具自举")
    reports["hosts"] = {}
    verifiers = {"darwin-arm64": "macos-arm64", "linux-amd64": "linux-x64", "linux-arm64": "linux-arm64",
                 "windows-amd64": "WASI"}
    common_catalog, _ = compare_catalog(catalog)
    reference = reports["terminal"]
    common_sample = terminal_samples(reference, ["WASI", "windows-x64"])
    require(sorted(reference["targets"]) == sorted(set(verifiers.values()) - {"WASI"})
            and len(reference["rows"]) == len(catalog["rows"]), "原编报告缺少目标或入口")
    for target, asset in PORTABLE.items():
        d = records / ("qimo-portable-" + target)
        identity = target.replace("amd64", "x64").replace("windows", "win32")
        boot = json.loads(read(d / "ddc.json"))
        terminal = json.loads(read(d / "terminal.json"))
        require(boot["host"] == identity == terminal["here"] and boot["seed"] == proof["seed"],
                "宿主或种子不相符 " + target)
        ran = ["WASI"] if target == "windows-amd64" else ["WASI", verifiers[target]]
        require(terminal["ran"] == (0 if target == "windows-amd64" else catalog["built"])
                and terminal["targets"] == reference["targets"] and terminal_samples(terminal, ran) == common_sample
                and terminal["rows"] == reference["rows"], "原生映像或实机执行数量不一致 " + target)
        host = {"bootstrap": boot, "ranNative": terminal["ran"], "controlFlow": ran, "sha256": sha(assets[asset])}
        require(json.loads(read(d / "static-proof.json")) == checks, "静态保证与枚举结果不一致 " + target)
        require(json.loads(read(d / "value-flow.json")) == flow, "值流图或编译器全量验收不一致 " + target)
        require(json.loads(read(d / "contracts.json")) == {**randomized, "tool": host["sha256"]},
                "随机保证与枚举结果不一致 " + target)
        require(json.loads(read(d / "reference.json")) ==
                {**interpreter, "tool": host["sha256"], "targets": [verifiers[target]], "checks": 22},
                "源码参照执行记录不一致 " + target)
        require(json.loads(read(d / "imprint.json")) == {**imprint, "tool": host["sha256"]},
                "刻印输出或拒绝条件不一致 " + target)
        host["imprint"] = {"builds": imprint["builds"], "rejections": imprint["rejections"]}
        host["reference"] = {"checks": 22, "target": verifiers[target], "resultSHA256": interpreter["resultSHA256"]}
        host["contracts"] = {k: randomized[k] for k in ("count", "modelSHA256", "sourceSHA256", "resultSHA256")}
        for key in ("ir", "catalog", "registry", "box", "review", "escape"):
            value = json.loads(read(d / (key + ".json")))
            expected = reports[key]
            if key == "catalog":
                value, host["heap"] = compare_catalog(value)
                expected = common_catalog
            require(value == expected, "宿主报告不一致 " + target + "/" + key)
        for key in ("differential", "composition"):
            value = json.loads(read(d / (key + ".json")))
            common = {k: v for k, v in reports[key].items() if k not in {"tool", "qvm", "targets"}}
            require(value == {**common, "tool": host["sha256"], "qvm": None,
                              "targets": [verifiers[target], "BigInt"]}, "随行工具与差分记录不同 " + target)
            host[key] = {k: value[k] for k in ("count", "targets", "sourceSHA256", "resultSHA256")}
        reports["hosts"][target] = host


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
    source_archive(src, files, assets["Qimo-qimoc-source.json"])
    assets[VSIX] = read(records / "qimo-portable-linux-amd64" / VSIX)
    with zipfile.ZipFile(io.BytesIO(assets[VSIX])) as vs:
        require(len(set(vs.namelist())) == len(vs.namelist()) and vs.testzip() is None
                and vs.read("extension/LICENSE.txt") == src["LICENSE"]
                and vs.read("extension/package.json") == src["编辑器/VSCode/package.json"], "插件版本或许可不一致")
        for item in ("README.md", "extension.cjs", "bridge.cjs", "snippets.json",
                     "qimo.tmLanguage.json", "agreement.tmLanguage.json", "language.json"):
            require(vs.read("extension/" + item) == src["编辑器/VSCode/" + item], "插件内容不同 " + item)
    if strict:
        for name in (*TOOLS, "契墨研习台.html", VSIX):
            data = files[name] if name in files else assets[name]
            expected = f"| `{name}` | {len(data):,} | `{sha(data)}` |"
            require(expected.encode() in src["docs/验证.md"],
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
        doc_links(parts, src, commit)
        assets[name] = archive(parts, suffix)
        print(name, len(parts), "项", len(assets[name]), "字节", sha(assets[name]))

    # 把本轮测量放在单独的验收附件。时间样本随主机而变，程序和开发包不含计时结果。
    reports = {k: json.loads(read(native / (k + ".json"))) for k in
               ["differential", "composition", "ir", "formats", "business", "dictionary"]}
    reports["bench"] = json.loads(read(records / "benchmark" / "bench.json"))
    catalog = json.loads(read(native / "catalog.json"))
    reports["catalog"] = catalog
    validate_reports(src, records, proof, reports, catalog, assets)
    for key in ("differential", "composition"):
        require(reports[key]["tool"] == sha(files["qimo.exe"]) and
                reports[key]["count"] >= (100000 if strict else 4096), "缺少本轮差分 " + key)
    validate_benchmarks(src, reports, sha(files["qimo.exe"]))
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
