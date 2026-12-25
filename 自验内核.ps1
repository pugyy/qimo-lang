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
    Invoke-CoreCheck '示例/主程序.qm' '找零穷举' '5151.*10201' -TestMode
    Invoke-CoreCheck '示例/分支证明.qm' '计费边界' '穷举通过 计费 10' -TestMode
    Invoke-CoreCheck '示例/借墨/主程序.qm' '借墨测试' '同一本书不能借出两次' -TestMode
    Invoke-CoreCheck '示例/书架.qm' '书架测试' '事务回滚' -TestMode
    Invoke-CoreCheck '示例/回声.qm' '通信测试' '双向 TCP' -TestMode
    Invoke-CoreCheck '示例/量纲.qm' '量纲测试' '约去秒' -TestMode
    Invoke-CoreCheck '示例/词频.qm' '词频测试' '合并大小写' -TestMode
    Invoke-CoreCheck '示例/性质测试.qm' '性质测试' '字长 50' -TestMode
    Invoke-CoreCheck '示例/配送.qm' '配送测试' '达标 1000' -TestMode
    & $tool 窗口 '示例/借墨/主程序.qm' (Join-Path $work '借墨.exe')
    if($LASTEXITCODE){throw '借墨窗口编译失败'}
    $plan = & $tool 求变 docs/借期.qm 借期 30天 学生 工具书 --固定 身份
    if($LASTEXITCODE -or ($plan -join ' ') -notmatch '最少改动 1'){throw '求变结果错误'}
    $plan
    foreach ($suffix in @('exe','dll','wasm')) {
        $result = Join-Path $work "借期.$suffix"
        & $tool 刻印 docs/借期.qm 借期 $result --严约 docs/借期.qmc
        if($LASTEXITCODE -or !(Test-Path -LiteralPath $result)){throw "刻印失败 $suffix"}
        $bin=[IO.File]::ReadAllBytes($result)
        if($suffix -eq 'wasm'){
            if([BitConverter]::ToString($bin,0,8) -ne '00-61-73-6D-01-00-00-00'){throw 'Wasm 文件头错误'}
        } else {
            $header=[BitConverter]::ToInt32($bin,60)+24
            if([BitConverter]::ToInt32($bin,$header+224) -ne 0){throw '发现 CLR 依赖'}
            if($suffix -eq 'dll' -and [BitConverter]::ToInt32($bin,$header+120) -ne 0){throw '刻印动态库不应导入外部函数'}
        }
    }
    $decision=& (Join-Path $work '借期.exe') 教师 工具书
    if($LASTEXITCODE -or $decision -notmatch '7天.*工具书限借一周'){throw '刻印 EXE 返回不符'}
    $decision
    Write-Output "自主内核自验通过。验证文件保留在 $work"
} finally {
    [Console]::OutputEncoding=$oldOutput
    $env:PATH=$oldPath
    $env:QIMO_ALLOW=$oldAllow
    Pop-Location
}
