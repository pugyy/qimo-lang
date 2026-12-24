$ErrorActionPreference='Stop'
$oldPath=$env:PATH
$oldAllow=$env:QIMO_ALLOW
$oldOutput=[Console]::OutputEncoding
$work=Join-Path ([IO.Path]::GetTempPath()) ('QimoCheck-'+[Guid]::NewGuid())
Push-Location $PSScriptRoot
try {
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $env:PATH="$env:windir\System32;$env:windir"
    & "$PSScriptRoot\重建内核.ps1" $work
    $tool=Join-Path $work 'stage3.exe'
    if((Get-FileHash -LiteralPath $tool).Hash -ne (Get-FileHash .\qmcc.exe).Hash){throw '与附带编译器不同'}
    function Invoke-CoreCheck {
        param([string]$Source,[string]$Name,[string]$Pattern,[switch]$TestMode)
        $target=Join-Path $work ($Name+'.exe')
        $flags=@()
        if($TestMode){$flags+= '--测试'}
        & $tool $Source $target @flags
        if($LASTEXITCODE){throw "编译失败 $Source"}
        $params=@()
        if($Name -eq '寄单'){$params+='示例/寄单/订单.csv'}
        $output=& $target @params
        if($LASTEXITCODE -or ($output -join ' ') -notmatch $Pattern){throw "运行结果不符 $Name"}
        $output
    }
    & $tool 严守 '示例/中文规则.qm' '示例/免邮约定.qmc'
    if($LASTEXITCODE){throw '自主严守复测失败'}
    $changes=& $tool 影响 '示例/寄单/旧版.qm' '示例/寄单/计费.qm' 运费 '示例/寄单/订单.csv'
    if($LASTEXITCODE -or ($changes -join ' ') -notmatch 'A002'){throw '影响复测失败'}
    $changes
    Invoke-CoreCheck '示例/寄单/主程序.qm' '寄单' 'A006,0,退款单不收运费'
    Invoke-CoreCheck '示例/寄单/主程序.qm' '寄单测试' '指出错误所在的记录' -TestMode
    Invoke-CoreCheck '示例/泛型.qm' '泛型测试' '泛型与回执' -TestMode
    Invoke-CoreCheck '示例/回收压力.qm' '回收压力' '^1088890 \d+ \d+ \d+'
    Write-Output "自主内核自验通过。验证文件保留在 $work"
} finally {
    [Console]::OutputEncoding=$oldOutput
    $env:PATH=$oldPath
    $env:QIMO_ALLOW=$oldAllow
    Pop-Location
}
