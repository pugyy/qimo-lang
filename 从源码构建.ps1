# 第一遍用 QVM 编译契墨内核，第二遍嵌入已自举的 qmcc。
param([string]$GoExe='go.exe')
$ErrorActionPreference='Stop'
$go=(Get-Command $GoExe -CommandType Application|Select-Object -First 1).Source
$root=Join-Path $PSScriptRoot 'rebuild'
$staging=Join-Path $root ('source-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging|Out-Null
foreach($name in 'compiler','内核','vm','studio','示例','重建.ps1','重建内核.ps1'){
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $staging -Recurse
}
Push-Location $staging
try {
    # 第一遍只用 QVM，重置暂存目录中的嵌入文件，防止误用旧版。
    [IO.File]::WriteAllBytes((Join-Path $staging 'compiler/qmcc.exe'),[byte[]]@())
    & .\重建.ps1 -GoExe $go
    & .\rebuild\qimo.exe 运行 内核/编译器.qm 内核/编译器.qm qmcc.exe
    if($LASTEXITCODE -or !(Test-Path -LiteralPath qmcc.exe)){throw '不能从 QVM 构建独立编译器'}
    & .\重建内核.ps1 (Join-Path $staging 'boots')
    if((Get-FileHash .\boots\stage3.exe).Hash -ne (Get-FileHash .\qmcc.exe).Hash){throw 'QVM 与自举编译器不一致'}
    Copy-Item -LiteralPath .\qmcc.exe -Destination .\compiler\qmcc.exe -Force
    & .\重建.ps1 -GoExe $go
    foreach($tool in '.\rebuild\qimo.exe','.\qmcc.exe'){
        & $tool 严守 示例/中文规则.qm 示例/免邮约定.qmc
        if($LASTEXITCODE){throw '工具校验失败'}
    }
    foreach($file in 'host.exe','forms.exe','emit.exe','portable.dll','runtime.src','qmcc.exe'){
        Copy-Item -LiteralPath ".\compiler\$file" -Destination "$PSScriptRoot\compiler\$file" -Force
    }
    Copy-Item -LiteralPath .\rebuild\qimo.exe,.\rebuild\契墨工作台.exe,.\qmcc.exe -Destination $PSScriptRoot -Force
    Write-Output "已生成 qimo.exe、qmcc.exe 和契墨工作台.exe。中间文件在 $staging"
} finally { Pop-Location }
