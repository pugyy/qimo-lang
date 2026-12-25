param([switch]$Bench,[switch]$Gate,[switch]$Native,[switch]$Scale)
$ErrorActionPreference='Stop'
$before=$env:PYTHONUTF8
$env:PYTHONUTF8='1'
Push-Location $PSScriptRoot
try{
    foreach($test in 'check','extended','project','first','qvm','industrial','forge','metal','ink','front','solo','cast','coverage_qmcc','native_window'){
        python "qa/$test.py"
        if($LASTEXITCODE){throw "验证失败 $test"}
    }
    $shot=Join-Path ([IO.Path]::GetTempPath()) ("qimo-test-"+[guid]::NewGuid()+".png")
    $p=Start-Process -FilePath "$PSScriptRoot\契墨工作台.exe" -ArgumentList ('--selftest "'+$shot+'"') -WindowStyle Hidden -PassThru
    if(-not $p.WaitForExit(60000)){$p.Kill();throw "工作台超时"}
    if($p.ExitCode -or (Get-Content -Raw "$shot.log").Trim() -ne 'PASS'){throw "工作台验证失败 $shot.log"}
    Remove-Item -LiteralPath $shot,"$shot.log"
    Write-Output 'PASS 工作台自检'
    if($Native){
        python qa/native.py
        if($LASTEXITCODE){throw "原生验证失败"}
    }
    if($Scale){
        python bench/scale.py --check
        if($LASTEXITCODE){throw "大项目门禁未通过"}
    }
    if($Gate){
        python bench/general.py --check
        if($LASTEXITCODE){throw "通用性能回退超过 20%"}
    }elseif($Bench){
        python bench/general.py
        if($LASTEXITCODE){throw "通用基准失败"}
    }
    if($Bench){
        python bench/qvm.py
        if($LASTEXITCODE){throw "基准失败"}
    }
}finally{Pop-Location;$env:PYTHONUTF8=$before}
