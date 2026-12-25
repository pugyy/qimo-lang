param([switch]$Update)
$ErrorActionPreference='Stop'
$tool=Join-Path (Split-Path $PSScriptRoot) 'qmcc.exe'
$snapshot=Join-Path $PSScriptRoot '基座.qm'
$fresh=Join-Path ([IO.Path]::GetTempPath()) ("qm-"+[guid]::NewGuid()+".qm")
& $tool 铸基 (Join-Path $PSScriptRoot '本机/运行库.qm') $fresh
if($LASTEXITCODE){throw '铸基失败'}
if(Test-Path -LiteralPath $snapshot){
    if((Get-FileHash -LiteralPath $fresh).Hash -eq (Get-FileHash -LiteralPath $snapshot).Hash){
        Write-Output '运行库逐字节一致'
        Remove-Item -LiteralPath $fresh
        return
    }
    if($Update){Copy-Item -LiteralPath $snapshot -Destination ($snapshot+'.'+[guid]::NewGuid()+'.bak')}
}
if(!$Update){throw "运行库快照缺失或不同，检查 $fresh 后可用 -Update 更新"}
Copy-Item -LiteralPath $fresh -Destination $snapshot -Force
Remove-Item -LiteralPath $fresh
Write-Output '快照已更新，请重新自举编译器'
