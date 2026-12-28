#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Tool,
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSHA256,
    [switch]$Full,
    [switch]$Stress,
    [string]$ExportTools,
    [switch]$RequireSameTool
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = Split-Path -Parent $PSScriptRoot
if (!$Tool) { $Tool = Join-Path $root 'qimo.exe' }
$Tool = (Resolve-Path -LiteralPath $Tool).Path
function Get-Digest([string]$Path) {
    (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}
function Invoke-QimoCheck([string[]]$CommandLine) {
    $log = & $Tool @CommandLine 2>&1
    if ($LASTEXITCODE -ne 0) { throw "qimo $CommandLine 失败 $log" }
    $log -join [Environment]::NewLine
}
function Test-LocalTool {
    $version = Invoke-QimoCheck @('版本','--json') | ConvertFrom-Json
    if ($version.version -ne '1.0.0' -or $version.target -ne 'windows-x64' -or
        $version.toolSHA256 -ne (Get-Digest $Tool)) { throw '版本、目标或工具摘要错误' }
    $report = Invoke-QimoCheck @('自检','--json') | ConvertFrom-Json
    if (!$report.ok -or $report.checks.Count -lt 7 -or $report.toolSHA256 -ne $version.toolSHA256) {
        throw '内置自检未通过'
    }
    Write-Host "契墨 $($version.version) 自检 $($report.checks.Count) 项通过 $($version.toolSHA256)"
}
# 仅用于已公布摘要的旧种子。旧版的网端操作表缺少第 294 至 299 项，先让它铸造
# 一次过渡工具。两组运行库均从 .qm 生成，绝不把仓库里的生成文件当作信任根。
function New-QimoBridge([string]$Folder) {
    $source = Join-Path $Folder '内核'
    $native = Join-Path $source '本机'
    New-Item -ItemType Directory -Path $native -ErrorAction Stop | Out-Null
    foreach ($sub in @('','本机')) {
        $from = Join-Path "$root/内核" $sub
        $to = Join-Path $source $sub
        foreach ($f in Get-ChildItem -LiteralPath $from -File) {
            if ($f.Name -in '基座.qm','网基.qm') {continue}
            if ($f.Extension -ne '.qm' -and $f.Name -ne '契墨印.ico') {continue}
            if ($f.LinkType) {throw "引导源码不能经过链接 $($f.Name)"}
            Copy-Item -LiteralPath $f.FullName -Destination $to
        }
    }
    # 老种子只负责编译铸库工具，不读取新方言的低层布局或 random_get。
    # 两个占位入口调用即停止。第一代铸库工具从当前源码生成两份基座后立即替换它们。
    [IO.File]::WriteAllText("$source/基座.qm",'函数 基座（） → 列表[文本] { 断言 假; 返回 [“”] }')
    [IO.File]::WriteAllText("$source/网基.qm",'函数 网座（） → 网像 { 终止（“未完成过渡铸网”） }')
    $compiler = Join-Path $Folder 'qmcc.exe'
    $developer = Join-Path $Folder 'qimo.exe'
    # 旧种子只懂单参数终止。仅为第一代编译器适配报错出口，生成下一代前还原原文。
    # 后续重建和独立解释器均直接使用同一份未经改写的源码。
    $front = Join-Path $source '规则前端.qm'
    $text = [IO.File]::ReadAllText($front)
    $typed = '终止（编号，文件，行，列，说明）'
    $legacy = '终止（文件 + “:” + 文本（行） + “:” + 文本（列） + “  ” + 说明 + “ [” + 编号 + “]”）'
    if ($text.IndexOf($typed) -lt 0 -or $text.IndexOf($typed) -ne $text.LastIndexOf($typed)) {throw '旧种子的诊断适配位置不唯一'}
    $restore = @{}
    try {
        foreach ($file in Get-ChildItem -LiteralPath $source -File -Filter '*.qm') {
            if ($file.Name -in '基座.qm','网基.qm') {continue}
            $raw = [IO.File]::ReadAllText($file.FullName)
            if (!$raw.Contains('终止（') -and $file.Name -ne '中间表示.qm') {continue}
            # 过渡编译器的报错简写。仅转换形如 终止（“E123”，…）的固定编号及明确的文件参数。
            $s = $raw.Replace($typed,$legacy)
            # 过渡工具内部仍用历史种子的帧槽统计，只有首轮适配两个符号，之后恢复原文。
            $s = $s.Replace('返回 帧槽数（流，参数数）','返回 帧槽数（替换（替换（流，“I0@”，“E8@”），“I1”，“B9”），参数数）')
            $s = $s.Replace('令 页 = 核词页（原文，编号，路径）','接 页 = 词元页（原文，编号） 否则 错 { 终止（错） }')
            $s = $s -creplace '终止（“(E[0-9]{3})”，(路径|清单|锁径)，(?:行号|0)，0，','终止（“[$1] ” + $2 + “ ” + '
            $s = $s -creplace '终止（“(E[0-9]{3})”，','终止（“[$1] ” + '
            # 首发种子不能传递排序比较器。首轮用同一版在前函数做稳定插入排序。
            # 第二轮恢复标准库的比较器排序，随后与异源重建逐字节核对。
            if ($file.Name -eq '版本求解.qm') {
                $sort = '排序（取值（集，名，无版本（）），版在前）'
                if (!$s.Contains($sort)) {throw '过渡版本排序位置已改变'}
                $s = $s.Replace($sort,'过渡排序（取值（集，名，无版本（）））') + @"

函数 过渡排序（原：列表[语义版本]） → 列表[语义版本] {
    令 可变 列 = 原
    遍历 i，版 在 原 {
        令 可变 j = i
        当 j > 0 且 版在前（版，列[j-1]） {
            列[j] = 列[j-1]
            j = j-1
        }
        列[j] = 版
    }
    返回 列
}
"@
            }
            if ($s -ceq $raw) {continue}
            $restore.Add($file.FullName,$raw)
            [IO.File]::WriteAllText($file.FullName,$s)
        }
        # 旧版工具只有旧版运行库入口表。第一轮只用来从本机源码生成当前入口表，
        # 再由同一个旧版工具将它们编入过渡编译器，避免读取仓库内预生成的二进制段。
        $maker = Join-Path $Folder '铸库.exe'
        Invoke-QimoCheck @('构建',"$source/编译器.qm",$maker) | Write-Host
        & $maker 铸基 "$native/运行库.qm" "$Folder/基座.qm" | Write-Host
        if ($LASTEXITCODE -ne 0) {throw '过渡本机运行库构建失败'}
        & $maker 铸网 $native "$Folder/网基.qm" | Write-Host
        if ($LASTEXITCODE -ne 0) {throw '过渡网页运行库构建失败'}
        foreach ($name in '基座.qm','网基.qm') {
            Copy-Item -LiteralPath "$Folder/$name" -Destination "$source/$name" -Force -ErrorAction Stop
        }
        Invoke-QimoCheck @('构建',"$source/编译器.qm",$compiler) | Write-Host
    } finally {
        foreach ($file in $restore.Keys) {[IO.File]::WriteAllText($file,$restore[$file])}
    }
    & $compiler 铸具 "$source/开发器.qm" $developer
    if ($LASTEXITCODE -ne 0) {throw '过渡开发器构建失败'}
    return $developer
}
if ($ExpectedSHA256 -and (Get-Digest $Tool) -ne $ExpectedSHA256) {
    throw '种子摘要与指定值不符，已停止'
}
$seed = $Tool
$work = Join-Path ([IO.Path]::GetTempPath()) ('qimo-check-' + [guid]::NewGuid().ToString('N'))
$previousEncoding = [Console]::OutputEncoding
Push-Location -LiteralPath $root
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    New-Item -ItemType Directory -Path $work | Out-Null
    Test-LocalTool
    if ($Full -or $Stress -or $RequireSameTool) {
        if ((Get-Digest $seed) -eq '12646702694e84b2caaa86adb772e8bf15dd10a2859afc958f2e58e5b28b523e') {
            $Tool = New-QimoBridge (Join-Path $work '过渡')
            Test-LocalTool
        }
        $build = Join-Path $work '自举'
        $log = Invoke-QimoCheck @('自举',$build,'--内核',"$root/内核")
        if ($log -notmatch '自举通过') { throw $log }
        $Tool = Join-Path $build 'qimo.exe'
        Test-LocalTool
        foreach ($name in '基座.qm','网基.qm') {
            if ((Test-Path -LiteralPath "$root/内核/$name") -and (Get-Digest "$build/内核/$name") -ne (Get-Digest "$root/内核/$name")) {throw "生成运行库不符 $name"}
        }
        if ($RequireSameTool) {
            foreach ($name in 'qimo.exe','qmcc.exe','契墨工作台.exe') {
                if ((Get-Digest "$build/$name") -ne (Get-Digest (Join-Path (Split-Path $seed) $name))) {
                    throw "发行文件与重建结果不同 $name"
                }
            }
        }
        & node "$PSScriptRoot/异源自举.cjs" --compare $build --report "$work/ddc.json"
        if ($LASTEXITCODE -ne 0) {throw '异源双重编译不一致'}
        Invoke-QimoCheck @('研习台',"$root/研习台","$work/复建.html") | Write-Host
        if ((Test-Path -LiteralPath "$root/契墨研习台.html") -and (Get-Digest "$work/复建.html") -ne (Get-Digest "$root/契墨研习台.html")) {
            throw '网页编译器、素材或离线 HTML 版本不一致'
        }
    }
    $lock = Invoke-QimoCheck @('核包','示例/并行索引','--json') | ConvertFrom-Json
    if (!$lock.ok -or $lock.packages.计词 -ne (Get-Digest '示例/并行索引/包/计词.qm')) { throw '依赖摘要不一致' }
    $samples = @(Get-ChildItem -LiteralPath '示例/算法' -Filter '*.qm' -File)
    if ($samples.Count -lt 3) { throw '缺少算法示例' }
    foreach ($file in $samples.FullName + @('扩展/有序查找.qm','示例/小书房','示例/借墨','示例/任务组.qm','示例/精确计费.qm')) {
        $log = Invoke-QimoCheck @('测试',$file)
        if ($log -notmatch '通过') { throw "缺少通过记录 $file" }
        Write-Host "通过 $(Split-Path $file -Leaf)"
    }
    Invoke-QimoCheck @('兼容','示例/寄单','docs/寄单接口.json') | Write-Host
    Invoke-QimoCheck @('兼容','示例/寄单','docs/寄单行为.json','--行为') | Write-Host
    if ($Full -or $Stress) {
        & node "$PSScriptRoot/源码铸网.cjs" --check-html "$work/复建.html"
        if ($LASTEXITCODE -ne 0) {throw '离线页与独立构建的随行编译器不符'}
        & node "$PSScriptRoot/权限核对.cjs"
        if ($LASTEXITCODE -ne 0) {throw '标准库签名与权限不符'}
        & node "$PSScriptRoot/文法核验.cjs"
        if ($LASTEXITCODE -ne 0) {throw '规范文法与实际源码不一致'}
        & node "$PSScriptRoot/更新参考.cjs" $Tool --check "$build/内核"
        if ($LASTEXITCODE -ne 0) {throw '公开接口或错误目录未同步'}
        $options = @($Tool,$work)
        if ($Stress) { $options += '--stress' }
        & node --no-warnings "$PSScriptRoot/集成回归.cjs" @options
        if ($LASTEXITCODE -ne 0) { throw '集成回归失败' }
        & node "$PSScriptRoot/编辑器片段.cjs" $Tool
        if ($LASTEXITCODE -ne 0) {throw '编辑器片段验收失败'}
        & node "$PSScriptRoot/竞争验收.cjs" $Tool
        if ($LASTEXITCODE -ne 0) { throw '文件竞争检查验收失败' }
        & node --no-warnings "$PSScriptRoot/语言验收.cjs" $Tool "$work/复建.html"
        if ($LASTEXITCODE -ne 0) { throw "语言与研习台验收失败，Node 退出码 $LASTEXITCODE" }
    }
    if ($ExportTools) {
        if (!$Full -and !$Stress) {throw '仅完整验收可导出工具'}
        if (Test-Path -LiteralPath $ExportTools) {throw '导出目录必须是新目录'}
        New-Item -ItemType Directory -Path $ExportTools | Out-Null
        Copy-Item -LiteralPath "$work/ddc.json" -Destination $ExportTools
        Copy-Item -LiteralPath "$work/复建.html" -Destination "$ExportTools/契墨研习台.html"
        foreach ($name in '基座.qm','网基.qm') {
            Copy-Item -LiteralPath "$build/内核/$name" -Destination $ExportTools
        }
        foreach ($name in 'qimo.exe','qmcc.exe','契墨工作台.exe') {
            Copy-Item -LiteralPath "$build/$name" -Destination $ExportTools
        }
    }
    Write-Host '本轮验收通过'
} finally {
    [Console]::OutputEncoding = $previousEncoding
    Pop-Location
    if ((Split-Path -Leaf $work) -match '^qimo-check-[0-9a-f]{32}$' -and
        (Split-Path $work) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
