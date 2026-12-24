param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
$target=[IO.Path]::GetFullPath($Directory)
if(Test-Path -LiteralPath $target){throw '需要全新的自举目录'}
New-Item -ItemType Directory -Path $target|Out-Null
$tool=Join-Path $PSScriptRoot 'qmcc.exe'
$inputFile=Join-Path $PSScriptRoot '内核\编译器.qm'
$previous=''
foreach($i in 1..3){
    $next=Join-Path $target "stage$i.exe"
    & $tool $inputFile $next
    if($LASTEXITCODE){throw "第 $i 代自举失败"}
    $hash=(Get-FileHash -LiteralPath $next).Hash
    Write-Output "stage$i  $hash"
    if($i -gt 1 -and $hash -ne $previous){throw '前后两代不同，请检查源码与基座'}
    $previous=$hash
    $tool=$next
}
if($hash -ne (Get-FileHash (Join-Path $PSScriptRoot 'qmcc.exe')).Hash){
    Write-Warning '新内核与随包快照不同，未覆盖原文件。'
}
Write-Output "自举通过  $tool"
