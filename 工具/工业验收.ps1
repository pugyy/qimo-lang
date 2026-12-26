#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Tool,
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSHA256,
    [switch]$Full,
    [switch]$Stress,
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
        $build = Join-Path $work '自举'
        $log = Invoke-QimoCheck @('自举',$build,'--内核',"$root/内核")
        if ($log -notmatch '自举通过') { throw $log }
        $Tool = Join-Path $build 'qimo.exe'
        Test-LocalTool
        if ($RequireSameTool) {
            foreach ($name in 'qimo.exe','qmcc.exe','契墨工作台.exe') {
                if ((Get-Digest "$build/$name") -ne (Get-Digest (Join-Path (Split-Path $seed) $name))) {
                    throw "发行文件与重建结果不同 $name"
                }
            }
        }
        Invoke-QimoCheck @('研习台',"$root/研习台","$work/复建.html") | Write-Host
        if ((Get-Digest "$work/复建.html") -ne (Get-Digest "$root/契墨研习台.html")) {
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
    if ($Full -or $Stress) {
        $options = @($Tool,$work)
        if ($Stress) { $options += '--stress' }
        & node --no-warnings "$PSScriptRoot/集成回归.cjs" @options
        if ($LASTEXITCODE -ne 0) { throw '集成回归失败' }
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
