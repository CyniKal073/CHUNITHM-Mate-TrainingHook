param(
    [Parameter(Mandatory = $true)][int]$GamePid,
    [Parameter(Mandatory = $true)][string]$ScriptPath,
    [Parameter(Mandatory = $true)][string]$StopPath,
    [int]$MaxMinutes = 60,
    [string]$Node = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($Node)) {
    $found = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($found) {
        $Node = $found.Source
    }
    elseif (Test-Path -LiteralPath "C:\Program Files\nodejs\node.exe") {
        $Node = "C:\Program Files\nodejs\node.exe"
    }
    else {
        throw "未找到 node.exe，请用 -Node 指定路径"
    }
}
$node = $Node
$hostScript = Join-Path $PSScriptRoot "probe_host.mjs"
$baseName = [System.IO.Path]::GetFileNameWithoutExtension($StopPath)
$outLog = Join-Path $PSScriptRoot ("$baseName.out.log")
$errLog = Join-Path $PSScriptRoot ("$baseName.err.log")

if (Test-Path -LiteralPath $StopPath) {
    Remove-Item -LiteralPath $StopPath -Force
}

$argumentList = @(
    "`"$hostScript`"",
    "--pid $GamePid",
    "--script `"$ScriptPath`"",
    "--stop `"$StopPath`"",
    "--max-minutes $MaxMinutes"
)

$process = Start-Process -FilePath $node -ArgumentList $argumentList `
    -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
    -PassThru

Start-Sleep -Seconds 4

if ($process.HasExited) {
    Write-Output "host_exited code=$($process.ExitCode)"
    if (Test-Path -LiteralPath $errLog) {
        Get-Content -LiteralPath $errLog -Tail 10
    }
} else {
    Write-Output "host_started pid=$($process.Id) out=$outLog err=$errLog"
    if (Test-Path -LiteralPath $outLog) {
        Get-Content -LiteralPath $outLog -Tail 5
    }
}
