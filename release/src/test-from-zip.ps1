param(
    [Parameter(Mandatory = $true)][string]$ZipPath,
    [Parameter(Mandatory = $true)][string]$TargetDir,
    [int]$WaitSeconds = 30
)

$ErrorActionPreference = "Stop"

if (Test-Path -LiteralPath $TargetDir) {
    throw "target already exists: $TargetDir"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $TargetDir)
Write-Output "extracted_to=$TargetDir"

$exe = Join-Path $TargetDir "CHUNITHM-TrainingHook-v44.0\CHUNITHM-TrainingHook.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    throw "exe missing after extract: $exe"
}

$runtime = Join-Path $env:LOCALAPPDATA "CHUNITHM-TrainingHook"
$statusPath = Join-Path $runtime "probe_host_status.txt"

$process = Start-Process -FilePath $exe -ArgumentList "--silent" -PassThru
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$state = ""
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 400
    if (Test-Path -LiteralPath $statusPath) {
        $state = (Get-Content -LiteralPath $statusPath -Raw).Trim()
        if ($state -match "state=(loaded|error)") {
            break
        }
    }
}

Write-Output "launcher_exited=$($process.HasExited)"
Write-Output "status=$state"

$panel = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like "*training-panel.ps1*" })
Write-Output "panel_processes=$($panel.Count)"

$hostPidPath = Join-Path $runtime "probe_host.pid"
if (Test-Path -LiteralPath $hostPidPath) {
    Write-Output ("host_pid={0}" -f (Get-Content -LiteralPath $hostPidPath -Raw).Trim())
}
