param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [Parameter(Mandatory = $true)][string]$RuntimeDir,
    [int]$WaitSeconds = 25
)

$statusPath = Join-Path $RuntimeDir "probe_host_status.txt"
$hostPidPath = Join-Path $RuntimeDir "probe_host.pid"
$launcherLog = Join-Path $RuntimeDir "launcher.log"

function Get-HostPid {
    if (-not (Test-Path -LiteralPath $hostPidPath)) {
        return 0
    }
    $text = (Get-Content -LiteralPath $hostPidPath -Raw).Trim()
    $value = 0
    if ([int]::TryParse($text, [ref]$value)) {
        return $value
    }
    return 0
}

$before = Get-HostPid
Write-Output "host_pid_before=$before"

$launcher = Start-Process -FilePath $Exe -ArgumentList "--silent" -PassThru
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 400
    if ($launcher.HasExited) {
        break
    }
}
Write-Output "launcher_exited=$($launcher.HasExited) exit=$($launcher.ExitCode)"

$state = ""
if (Test-Path -LiteralPath $statusPath) {
    $state = (Get-Content -LiteralPath $statusPath -Raw).Trim()
}
Write-Output "status=$state"
Write-Output "host_pid_after=$(Get-HostPid)"

$panel = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like "*training-panel.ps1*" })
Write-Output "panel_processes=$($panel.Count)"
foreach ($item in $panel) {
    Write-Output "panel_pid=$($item.ProcessId)"
}

if (Test-Path -LiteralPath $launcherLog) {
    Write-Output "--- launcher.log tail ---"
    Get-Content -LiteralPath $launcherLog -Tail 6 | ForEach-Object { Write-Output $_ }
}
