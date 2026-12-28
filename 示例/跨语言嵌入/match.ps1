#Requires -Version 7.2
param(
    [Parameter(Position=0)] [string]$Dll,
    [Parameter(Position=1, ValueFromRemainingArguments)] [string[]]$Cells,
    [switch]$Text,
    [string]$Sha256
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$table = $null
try {
    if (-not $Dll) { throw '请给出刻印 DLL 路径和输入值' }
    if (-not ('Qimo.RuleTable' -as [type])) {
        Add-Type -LiteralPath (Join-Path $PSScriptRoot 'QimoRuleTable.cs')
    }
    $file = (Resolve-Path -LiteralPath $Dll).ProviderPath
    $table = if ($PSBoundParameters.ContainsKey('Sha256')) {
        [Qimo.RuleTable]::new($file, $Sha256)
    } else {
        [Qimo.RuleTable]::new($file)
    }
    $result = if ($Text) { $table.DecideText($Cells) } else { $table.DecideRaw($Cells) }
    $item = [ordered]@{row=$result.Row; value=$result.Value; reason=$result.Reason}
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $item -Compress))
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
} finally {
    if ($null -ne $table) { $table.Dispose() }
}
