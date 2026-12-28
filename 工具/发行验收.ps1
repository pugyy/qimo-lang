#requires -Version 7.2
# 仅用于已确认来源的发行制品。下面会执行两个 ZIP 里的开发工具和示例。
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [ValidatePattern('^[0-9a-fA-F]{40}$')][string]$Commit,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ManifestSHA256,
    [switch]$Rebuild
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$dir = (Resolve-Path -LiteralPath $Directory).Path
function Assert-QimoDigest([string]$File, [string]$SHA256) {
    $entry = Get-Item -LiteralPath $File
    if ($entry.PSIsContainer -or $entry.LinkType -or
        (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash -ne $SHA256) {
        throw "不是预期的发行文件 $File"
    }
}
function Invoke-QimoKit([string]$Program, [string[]]$Arguments) {
    $lines = & $Program @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw "验收失败 $Program $Arguments $lines" }
    $lines -join [Environment]::NewLine
}
function Test-QimoFileExamples([string]$Root, [string]$Program, [bool]$FullKit) {
    # 始终使用固定参数执行，文档只用于逐行比对。
    function Invoke-QimoSample([string]$Guide, [string[]]$Arguments) {
        $line = '.\qimo.exe ' + ($Arguments -join ' ')
        if ([IO.File]::ReadAllLines((Join-Path $Root "docs/$Guide.md")) -cnotcontains $line) {
            throw "手册与验证命令不一致 $line"
        }
        $null = Invoke-QimoKit $Program $Arguments
    }
    Invoke-QimoSample '应用开发' @('沙箱','示例/销售汇总.qm','--带入','示例/销售样表/1月.xlsx','--带入','示例/销售样表/2月.xlsx','--取回','销售汇总.xlsx','销售汇总.xlsx','--','1月.xlsx','2月.xlsx')
    Invoke-QimoSample '应用开发' @('沙箱','示例/寄单','--带入','示例/寄单/订单.csv','--取回','计费明细.csv','计费明细.csv','--','订单.csv','计费明细.csv')
    Invoke-QimoSample '应用开发' @('沙箱','示例/账本','--带入','示例/账本/明细.txt','--取回','账本汇总.json','账本汇总.json','--','明细.txt','账本汇总.json')
    $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $Root '销售汇总.xlsx'))
    try {
        $reader = [IO.StreamReader]::new($zip.GetEntry('xl/worksheets/sheet1.xml').Open())
        try { [xml]$sheet = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $rows = @($sheet.worksheet.sheetData.row | ForEach-Object {
            ($_.c | ForEach-Object { $_.InnerText }) -join ','
        })
        if ($rows.Count -ne 3 -or $rows[1] -cne '杭州,2,100.00,50.00' -or $rows[2] -cne '武汉,3,20.00,6.67') {
            throw "销售汇总结果不符 $rows"
        }
    } finally { $zip.Dispose() }
    $delivery = @(Import-Csv -LiteralPath (Join-Path $Root '计费明细.csv'))
    if (($delivery.订单号 -join ',') -cne 'A001,A002,A003,A004,A005,A006' -or
        ($delivery.'运费（元）' -join ',') -cne '5,0,8,0,0,0' -or $delivery[5].依据 -cne '退款单不收运费') {
        throw '寄单样本的订单、金额或退款依据不符'
    }
    $ledger = [IO.File]::ReadAllText((Join-Path $Root '账本汇总.json')) | ConvertFrom-Json -AsHashtable
    if ($ledger.Count -ne 3 -or $ledger.交通 -ne 1500 -or $ledger.书籍 -ne 4500 -or $ledger.餐饮 -ne 2690) {
        throw '账本分类金额不符'
    }
    if ($FullKit) {
        Invoke-QimoSample '自铸' @('沙箱','示例/制印.qm','--取回','复铸图标.ico','复铸图标.ico','--','复铸图标.ico')
        Invoke-QimoSample '自铸' @('沙箱','内核/采字.qm','--取回','复采字界.qm','复采字界.qm','--','复采字界.qm')
        Assert-QimoDigest '复铸图标.ico' '20a63a20e45dde944ef9d34166f529dd2e54436f49ac4cc23cb0b8b1a5c48082'
        Assert-QimoDigest '复采字界.qm' '296b75d02a72d8c36b31e7da004f0878b43456edaf53a98ab4630c4fffc751a8'
    }
    Write-Host '通过  开发手册文件带入、取回与结果检查'
}
$manifest = Join-Path $dir 'Qimo-SHA256.txt'
if ($ManifestSHA256) {Assert-QimoDigest $manifest $ManifestSHA256}
$digests = @{}
foreach ($line in [IO.File]::ReadAllLines($manifest)) {
    if ($line -cnotmatch '^([0-9a-f]{64})  (Qimo-[A-Za-z0-9][A-Za-z0-9._-]*)$') {throw '附件摘要行无效'}
    $file = $Matches[2]
    if ($digests.ContainsKey($file) -or $file -eq 'Qimo-SHA256.txt') {throw '附件摘要重名'}
    $digests[$file] = $Matches[1]
    Assert-QimoDigest (Join-Path $dir $file) $digests[$file]
}
$info = [IO.File]::ReadAllText("$dir/Qimo-build.json") | ConvertFrom-Json -AsHashtable
if ($info.schema -ne 'qimo/release/1' -or $info.version -ne '1.0.0' -or
    $info.tag -cnotmatch '^v1\.0\.0\+build\.\d{8}$' -or $info.commit -cnotmatch '^[0-9a-f]{40}$' -or
    ($Commit -and $info.commit -cne $Commit) -or $info.assets.Count -lt 15 -or
    !$digests.ContainsKey('Qimo-build.json') -or $digests.Count -ne ($info.assets.Count+1)) {
    throw '附件数量、版本或提交号与发行清单不符'
}
foreach ($file in $info.assets.Keys) {
    if (!$digests.ContainsKey($file) -or $info.assets[$file].sha256 -cne $digests[$file] -or
        (Get-Item -LiteralPath (Join-Path $dir $file)).Length -ne $info.assets[$file].bytes) {
        throw "附件与发行清单不符 $file"
    }
}
$report = [IO.File]::ReadAllText("$dir/Qimo-verification.json") | ConvertFrom-Json -AsHashtable -Depth 100
if ($report.schema -ne 'qimo/verification/1' -or $report.commit -cne $info.commit) {throw '验证记录的提交不同'}
$parent = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))
$temp = Join-Path $parent ('qimo-kit-' + [guid]::NewGuid().ToString('N'))
$encoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    New-Item -ItemType Directory -Path $temp | Out-Null
    foreach ($compact in $true, $false) {
        if ($compact) {
            $zip = 'Qimo-Standalone-Windows-x64.zip'
            $root = Join-Path $temp 'Qimo-1.0.0-Standalone'
        } else {
            $zip = 'Qimo-Windows-x64.zip'
            $root = Join-Path $temp 'Qimo-1.0.0'
        }
        if (!$digests.ContainsKey($zip)) {throw "缺少 $zip"}
        [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $dir $zip), $temp)
        Push-Location -LiteralPath $root
        try {
            foreach ($file in 'qimo.exe','qmcc.exe','契墨工作台.exe') {
                Assert-QimoDigest $file $info.windows[$file]
            }
            Assert-QimoDigest 'packages/index.json' $info.index.sha256
            Assert-QimoDigest 'packages/qimo.qpub' $info.index.publicKeySHA256
            if ($compact) {
                foreach ($path in '内核','工具','契墨研习台.html') {
                    if (Test-Path -LiteralPath $path) {throw "精简包含有 $path"}
                }
            } else {
                foreach ($file in $info.windows.Keys) {
                    if ($file.Contains('..') -or [IO.Path]::IsPathRooted($file)) {throw '非法清单文件名'}
                    Assert-QimoDigest $file $info.windows[$file]
                }
                Assert-QimoDigest '契墨研习台.html' $digests['Qimo-Lab-Offline.html']
                Assert-QimoDigest '编辑器/Qimo-VSCode-1.0.0.vsix' $digests['Qimo-VSCode-1.0.0.vsix']
                if ($Rebuild) { & '.\工具\工业验收.ps1' -Full -RequireSameTool }
            }
            $tool = Join-Path $root 'qimo.exe'
            $version = Invoke-QimoKit $tool @('版本','--json') | ConvertFrom-Json
            if ("v$($version.version)+build.$($version.build)" -cne $info.tag -or
                $version.toolSHA256 -cne $info.windows['qimo.exe']) {throw '工具身份不符'}
            if (!(Invoke-QimoKit $tool @('自检','--json') | ConvertFrom-Json).ok) {throw '自检未通过'}
            $null = Invoke-QimoKit $tool @('验库','packages','--公钥','packages/qimo.qpub','--索引摘要',$info.index.sha256)
            $book = Invoke-QimoKit $tool @('运行','docs/借书.qm')
            if ($book.Trim() -cne '7册') {throw "借书示例输出意外 $book"}
            Test-QimoFileExamples $root $tool (!$compact)
            $null = Invoke-QimoKit $tool @('新建','书房','规则')
            $expected = Invoke-QimoKit $tool @('运行','书房')
            $null = Invoke-QimoKit $tool @('测试','书房')
            $null = Invoke-QimoKit $tool @('反推','书房','借期','7天')
            $null = Invoke-QimoKit $tool @('变更','书房/原案.qm','书房','借期','--明细','书房/借阅.csv',
                '--严约','书房/借期.qmc','--限改','书房/只改教师.qmc','--报告','借期.html')
            $html = [IO.File]::ReadAllText((Join-Path $root '借期.html'))
            if (!$html.Contains('J002') -or !$html.Contains('45') -or !$html.Contains('60')) {throw '借期报告缺失'}
            $null = Invoke-QimoKit $tool @('构建','书房','书房.exe')
            $actual = Invoke-QimoKit (Join-Path $root '书房.exe') @()
            if ($expected -cne $actual -or $actual -notmatch '在架 7册\s+教师借普通书 60天 教学备课') {
                throw "书房结果与说明不符 $actual"
            }
            $null = Invoke-QimoKit $tool @('刻印','书房','借期','借期.wasm','--严约','书房/借期.qmc')
            $row = Invoke-QimoKit 'node' @('示例/跨语言嵌入/match.cjs','借期.wasm','1','0') | ConvertFrom-Json
            if ($row.row -ne 3 -or $row.value -cne '60天' -or $row.reason -cne '教学备课') {throw 'Wasm 查询不符'}
            $null = Invoke-QimoKit $tool @('打包','示例/借墨','借墨.zip','--窗口','--严查')
            $null = Invoke-QimoKit $tool @('核卷','借墨.zip','--源码','示例/借墨')
            Write-Host "通过  $zip 发行字节、包测试、借书、书房、刻印和窗口项目交付"
        } finally { Pop-Location }
    }
    Write-Host "发行验收通过 $($info.tag) $($info.commit) 共 $($digests.Count + 1) 份附件"
} finally {
    [Console]::OutputEncoding = $encoding
    if ((Split-Path -Leaf $temp) -match '^qimo-kit-[0-9a-f]{32}$' -and (Split-Path $temp) -eq $parent -and
        (Test-Path -LiteralPath $temp) -and !(Get-Item -LiteralPath $temp).LinkType -and
        (Resolve-Path -LiteralPath $temp).Path -eq $temp) {
        Remove-Item -LiteralPath $temp -Recurse -Force
    }
}
