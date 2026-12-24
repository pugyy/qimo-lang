param(
    [Parameter(Mandatory=$true)][string]$Zig,
    [switch]$Update
)
$ErrorActionPreference='Stop'
$cc=(Resolve-Path -LiteralPath $Zig).Path
$version=& $cc version
if($LASTEXITCODE -or $version -ne '0.13.0'){throw '重建基座使用 Zig 0.13.0'}
Push-Location -LiteralPath $PSScriptRoot
try {
    $tempDir=Join-Path ([IO.Path]::GetTempPath()) ("qimo-runtime-"+[Guid]::NewGuid())
    New-Item -ItemType Directory $tempDir|Out-Null
    $obj=Join-Path $tempDir 'runtime.obj'
    $qm=Join-Path $tempDir '基座.qm'
    & $cc cc -target x86_64-windows-gnu -Oz -ffreestanding -fno-stack-protector -fno-asynchronous-unwind-tables -fno-unwind-tables -fno-builtin -fno-jump-tables -fno-vectorize -fno-slp-vectorize -fno-ident -c runtime.c -o $obj
    if($LASTEXITCODE){throw '运行库编译失败'}
    python -X utf8 library.py $obj $qm
    if($LASTEXITCODE){throw '基座打包失败'}
    if($Update){Copy-Item -LiteralPath $qm -Destination '基座.qm' -Force}
    if((Get-FileHash $qm).Hash -ne (Get-FileHash '基座.qm').Hash){throw "基座有变化。请先对照 $qm"}
    Write-Output "基座一致  $((Get-FileHash $qm).Hash)"
    Remove-Item -LiteralPath $obj,$qm
    Remove-Item -LiteralPath $tempDir
} finally {Pop-Location}
