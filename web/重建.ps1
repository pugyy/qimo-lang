param([string]$GoExe='go')
$ErrorActionPreference='Stop'
$tool=(Get-Command $GoExe -CommandType Application | Select-Object -First 1).Source
$root=Split-Path (Split-Path $tool)
if(!(Test-Path -LiteralPath "$root/lib/wasm/wasm_exec.js")){throw "请使用包含 lib/wasm/wasm_exec.js 的 Go 工具链"}
$wasm=Join-Path ([IO.Path]::GetTempPath()) ("qimo-"+[guid]::NewGuid().ToString('N')+".wasm")
$before=@{}
$settings=@{GOOS="js";GOARCH="wasm";GOROOT=$root;GOENV="off";GOWORK="off";GOPROXY="off";CGO_ENABLED="0";GOTOOLCHAIN="local";PYTHONUTF8="1"}
Push-Location "$PSScriptRoot/../compiler"
try{
    foreach($k in $settings.Keys){
        $before[$k]=[Environment]::GetEnvironmentVariable($k,"Process")
        [Environment]::SetEnvironmentVariable($k,$settings[$k],"Process")
    }
    & $tool build -trimpath -ldflags="-s -w" -o $wasm .
    if($LASTEXITCODE){throw "浏览器前端编译失败"}
    python "$PSScriptRoot/pack.py" $root $wasm
    if($LASTEXITCODE){throw "页面打包失败"}
    Write-Output "已更新契墨研习台.html 和 web/Go-LICENSE.txt"
}finally{
    Pop-Location
    foreach($k in $before.Keys){[Environment]::SetEnvironmentVariable($k,$before[$k],"Process")}
    if(Test-Path -LiteralPath $wasm){Remove-Item -LiteralPath $wasm}
}
