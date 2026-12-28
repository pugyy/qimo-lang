"""核对发行版同轮基准并将 Markdown 写到标准输出，不编译或运行附件里的程序。"""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
from 发行打包 import BENCH_SUITES, ROOT, read, require, validate_benchmarks


def test_validation(src, data, expected):
    def reject(change):
        altered = deepcopy(data)
        change(altered)
        try:
            validate_benchmarks(src, altered, expected)
        except ValueError:
            return
        raise ValueError("有误的基准报告被接受")

    reject(lambda r: r["dictionary"]["cases"].pop())
    reject(lambda r: r["business"]["cases"][0].update(expected="0"))
    reject(lambda r: r["bench"]["sha256"].update(reference="f" * 64))
    reject(lambda r: r["business"].update(cpu="other"))
    reject(lambda r: r["dictionary"]["cases"][0]["raw"]["go"].pop())
    reject(lambda r: r["bench"]["cases"][0]["raw"]["native"].__setitem__(2, -1))
    reject(lambda r: r["bench"]["cases"][0]["median"].update(native=0))
    reject(lambda r: r["bench"]["cases"][0].update(changePercent=-999))
    reject(lambda r: r["bench"]["sha256"].update(qvmTool="0" * 64))

    # 首轮超标可以追加两组，必须保留首轮并合计。恰好 20% 允许通过。
    def replace(r, series, median):
        c = r["bench"]["cases"][0]
        c["raw"] = {k: [100] * len(series) for k in c["raw"]}
        c["raw"]["native"] = series
        c["median"] = {k: 100 for k in c["raw"]}
        c["median"]["native"] = median
        c["changePercent"] = median - 100

    reject(lambda r: replace(r, [121] * 11, 121))
    reject(lambda r: replace(r, [121] * 33, 121))
    reject(lambda r: replace(r, [119] * 33, 119))
    for values in ([120] * 11, [121] * 11 + [120] * 22):
        copy = deepcopy(data)
        replace(copy, values, 120)
        validate_benchmarks(src, copy, expected)
    print("通过  十二组失真与缺失样本、回退边界和追加复测", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="与当前源码匹配的 Qimo-verification.json")
    parser.add_argument("--自检", action="store_true", help="同时检查错误输入和临界值")
    args = parser.parse_args()
    report = json.loads(read(args.file))
    require(report["schema"] == "qimo/verification/1", "请传入完整的验收报告")
    data = {k: report[k] for k in ("bench", "dictionary", "business", "composition", "differential")}
    expected = data["differential"]["tool"]
    src = {folder + "/" + name: read(ROOT / folder / name) for _, folder, _, _ in BENCH_SUITES
           for name in ("bench.json", "同轮.qm", "reference.go")}
    rows = validate_benchmarks(src, data, expected)
    if args.自检:
        test_validation(src, data, expected)
    table = data["bench"]
    print("Windows x64，" + table["cpu"].strip() + "，" + table["go"] + "。各列为每轮中位耗时，单位为毫秒，越小越快。")
    print()
    print("| 项目 | QVM | 历史原生 | 本版原生 | Go | 较历史原生 | 样本数 |")
    print("|---|---:|---:|---:|---:|---:|---:|")
    for name, times, change, count in rows:
        cells = ["%.3f" % (times[k] / 1e6) for k in ("qvm", "baseline", "native", "go")]
        print("| " + " | ".join([name, *cells, "%+.1f%%" % change, str(count)]) + " |")
    print()
    print("回退门槛以历史原生构建为基线，各项单独核对。百分比为负表示耗时缩短。")


if __name__ == "__main__":
    main()
