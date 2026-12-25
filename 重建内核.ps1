param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
$target=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Directory)
if(Test-Path -LiteralPath $target){throw '需要全新的自举目录'}
$core=Join-Path $target '内核'
New-Item -ItemType Directory -Path $core|Out-Null
$seed=Join-Path $PSScriptRoot 'qmcc.exe'
$tool=$seed
$src=Join-Path $PSScriptRoot '内核'
Get-ChildItem -LiteralPath $src -Filter '*.qm' -File | Where-Object Name -ne '基座.qm' | Copy-Item -Destination $core
Copy-Item -LiteralPath (Join-Path $src '本机') -Destination $core -Recurse
$kernel=Join-Path $core '本机/运行库.qm'
$image=Join-Path $core '基座.qm'
& $seed 铸基 $kernel $image
if($LASTEXITCODE){throw '从源码铸基失败'}
$inputFile=Join-Path $core '编译器.qm'
foreach($i in 1..3){
    $next=Join-Path $target "stage$i.exe"
    & $tool $inputFile $next
    if($LASTEXITCODE){throw "第 $i 代自举失败"}
    $hash=(Get-FileHash -LiteralPath $next).Hash
    Write-Output "stage$i  $hash"
    if($i -eq 3 -and $hash -ne $previous){throw '第二代与第三代自举结果不同'}
    $previous=$hash
    $tool=$next
}
$again=Join-Path $target '复铸.qm'
& $tool 铸基 $kernel $again
if($LASTEXITCODE -or (Get-FileHash -LiteralPath $again).Hash -ne (Get-FileHash -LiteralPath $image).Hash){throw '复铸结果不同'}
if($hash -ne (Get-FileHash -LiteralPath $seed).Hash){Write-Warning '新内核与随包快照不同，未覆盖原文件。'}
Write-Output "自举与复铸通过  $tool"
