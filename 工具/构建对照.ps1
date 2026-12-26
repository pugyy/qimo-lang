#requires -Version 7.2
# 只用于回归，构建历史编译器的 QVM 控制台目标。禁用旧自主入口、AOT 和窗体。
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutFile,
    [string]$GoExe = 'go.exe'
)
$ErrorActionPreference='Stop'
$rev='ae20943c778fa9f1325fa3d9db4c42f0093eac00'
$go=(Get-Command -Name $GoExe -CommandType Application | Select-Object -First 1).Source
$csc=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$out=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
if((Test-Path -LiteralPath $out) -or !($out.EndsWith('.exe'))){throw '请指定不存在的 .exe 文件'}
$place=Join-Path ([IO.Path]::GetTempPath()) ('qimo-vm-'+[guid]::NewGuid().ToString('N'))
$old=@{}
foreach($key in 'GOENV','GOPROXY','GOWORK','CGO_ENABLED','GOTOOLCHAIN','GOROOT'){
    $old[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
New-Item -ItemType Directory -Path $place | Out-Null
try{
    $env:GOENV='off'
    $env:GOPROXY='off'
    $env:GOWORK='off'
    $env:CGO_ENABLED='0'
    $env:GOTOOLCHAIN='local'
    $env:GOROOT=Split-Path (Split-Path $go)
    if ((git rev-parse "$($rev):compiler") -ne '0826d257a7e5ca5175047a3d9c2db4d09de4def7' -or
        (git rev-parse "$($rev):vm") -ne '430c170b54e38f6fa835977b63ab86cebd8698da'){
        throw '未找到受信的历史源码。请在包含 v1.0.0-preview.1 的完整 Git 仓库中运行。'
    }
    $archive=Join-Path $place 'src.zip'
    git archive --format=zip "--output=$archive" $rev -- compiler vm
    if ($LASTEXITCODE) {throw '导出 QVM 源码失败'}
    Expand-Archive -LiteralPath $archive -DestinationPath $place
    Push-Location -LiteralPath $place
    try{
        [string[]]$sources=(Get-ChildItem -LiteralPath 'vm' -File -Filter '*.cs' | Sort-Object Name).FullName
        & $csc /nologo /codepage:65001 /optimize+ /platform:x64 /target:exe /out:compiler/host.exe /r:System.Numerics.dll /r:System.Net.Http.dll /r:System.IO.Compression.dll /r:System.Xml.Linq.dll @sources
        if ($LASTEXITCODE) {throw '构建控制台运行器失败'}
        Set-Location -LiteralPath 'compiler'
        foreach($name in 'qmcc.exe','emit.exe','portable.dll','forms.exe','runtime.src'){
            $path=Join-Path $place "compiler/$name"
            if(Test-Path -LiteralPath $path){throw '预期历史源码不应包含成品'}
            [IO.File]::WriteAllBytes($path,[byte[]]@())
        }
        & $go build -mod=readonly -trimpath -buildvcs=false '-ldflags=-s -w' -o "$place/qvm.exe" .
        if ($LASTEXITCODE) {throw '构建 QVM 编译器失败'}
        [IO.File]::Copy("$place/qvm.exe",$out,$false)
        Write-Host "QVM 1.1 控制台 · $rev · $((Get-FileHash -LiteralPath $out).Hash)"
    }finally{Pop-Location}
}finally{
    foreach($key in $old.Keys){[Environment]::SetEnvironmentVariable($key,$old[$key],'Process')}
    if ((Split-Path -Leaf $place) -match '^qimo-vm-[0-9a-f]{32}$' -and
        (Split-Path $place) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())) {
        Remove-Item -LiteralPath $place -Force -Recurse
    }
}
