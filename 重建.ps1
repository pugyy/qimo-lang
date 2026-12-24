param([string]$GoExe='go.exe')
# 仅供维护编译器的开发者使用。普通 .qm 程序由 qimo.exe 独立构建。
$ErrorActionPreference='Stop'
$csc="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$go=(Get-Command $GoExe -CommandType Application).Source
$keys='GOENV','GOPROXY','GOWORK','GOTOOLCHAIN','CGO_ENABLED','GOROOT'
$old=@{}
foreach($key in $keys){$old[$key]=[Environment]::GetEnvironmentVariable($key,'Process')}
Push-Location $PSScriptRoot
try{
    $env:GOENV='off'
    $env:GOPROXY='off'
    $env:GOWORK='off'
    $env:GOTOOLCHAIN='local'
    $env:CGO_ENABLED='0'
    $env:GOROOT=Split-Path (Split-Path $go)
    New-Item -ItemType Directory -Force -Path rebuild | Out-Null
    foreach($kind in 'host','forms'){
        [string[]]$flags=if($kind -eq 'host'){@('/target:exe')}else{@('/target:winexe','/define:FORMS')}
        & $csc /nologo /codepage:65001 /optimize+ /platform:x64 @flags "/out:compiler/$kind.exe" /r:System.Numerics.dll /r:System.Net.Http.dll /r:System.IO.Compression.dll /r:System.Xml.Linq.dll vm\*.cs
        if($LASTEXITCODE){throw "运行器构建失败 $kind"}
    }
    & $csc /nologo /codepage:65001 /optimize+ /target:exe /platform:anycpu /define:PORTABLE /out:compiler/portable.dll /r:System.Numerics.dll /r:System.Net.Http.dll /r:System.IO.Compression.dll /r:System.Xml.Linq.dll vm\*.cs
    if($LASTEXITCODE){throw "控制台宿主构建失败"}
& "$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /codepage:65001 /optimize+ /target:exe /define:EMIT /platform:x64 /out:compiler/emit.exe /r:System.Numerics.dll /r:System.Net.Http.dll /r:System.IO.Compression.dll /r:System.Xml.Linq.dll vm\*.cs
if($LASTEXITCODE){throw 'Emitter build failed'}
[IO.File]::WriteAllText("${PSScriptRoot}/compiler/runtime.src",((Get-ChildItem vm/*.cs |Where-Object BaseName -notin 'Windows','Emitter','Test','Lowering' |ForEach-Object {"@@@"+$_.Name+[char]10+[IO.File]::ReadAllText($_.FullName)+[char]10}) -join ''))
    Push-Location compiler
    try {
        & $go test '-coverprofile=../rebuild/frontend.cover' ./...
        if($LASTEXITCODE){throw "前端测试失败"}
        & $go build -trimpath -ldflags="-s -w" -o ../rebuild/qimo.exe .
        if($LASTEXITCODE){throw "编译器重建失败"}
    } finally {Pop-Location}
    & $csc /nologo /codepage:65001 /target:winexe /optimize+ /out:rebuild\契墨工作台.exe /reference:System.Web.Extensions.dll studio\*.cs
    if($LASTEXITCODE){throw "工作台构建失败"}
    .\rebuild\qimo.exe 测试 示例\借墨
    if($LASTEXITCODE){throw "借墨测试失败"}
    Write-Output '已重建编译器与工作台，输出在 rebuild。'
} finally {
    foreach($key in $keys){[Environment]::SetEnvironmentVariable($key,$old[$key],'Process')}
    Pop-Location
}
