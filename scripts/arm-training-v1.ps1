param(
    [int]$GamePid = 0,
    [int]$MaxMinutes = 180,
    [int]$StartDelaySeconds = 6,
    [switch]$NoPanel,
    [switch]$Stop
)

$ErrorActionPreference = "Stop"

$dir = $PSScriptRoot
$probePath = Join-Path $dir "training_probe_v1.js"
$voidLog = Join-Path $dir "training_void.log"
$pauseLog = Join-Path $dir "training_probe.log"
$stopPath = Join-Path $dir "probe_host_training.stop"
$panelStop = Join-Path $dir "training_panel.stop"
$armLog = Join-Path $dir "arm-training-v1.log"
$startScript = Join-Path $dir "start-probe-host.ps1"
$panelScript = Join-Path $dir "training-panel.ps1"

function Write-ArmLog([string]$message) {
    $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message
    Add-Content -LiteralPath $armLog -Value $line -Encoding UTF8
}

function Get-ProbeHosts {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" `
        -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "probe_host\.mjs" }
}

if ($Stop) {
    Set-Content -LiteralPath $stopPath -Value "stop" -Encoding ASCII
    Set-Content -LiteralPath $panelStop -Value "stop" -Encoding ASCII
    Write-ArmLog "stop requested"
    Start-Sleep -Seconds 2
    $remaining = @(Get-ProbeHosts)
    if ($remaining.Count -eq 0) {
        Write-Output "training_stopped"
    } else {
        $pids = ($remaining | ForEach-Object { $_.ProcessId }) -join ","
        Write-Output "training_stop_pending pids=$pids"
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $probePath -PathType Leaf)) {
    throw "probe script missing: $probePath"
}

$existingHosts = @(Get-ProbeHosts)
if ($existingHosts.Count -gt 0) {
    $pids = ($existingHosts | ForEach-Object { $_.ProcessId }) -join ","
    Write-ArmLog "another probe host is already running pid=$pids; refusing"
    Write-Output "probe_host_already_running pid=$pids"
    exit 2
}

if ($GamePid -le 0) {
    $game = Get-Process -Name chusanApp -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -eq $game) {
        Write-ArmLog "chusanApp not running"
        Write-Output "training_game_missing"
        exit 1
    }
    $GamePid = $game.Id
}

Write-ArmLog "game pid=$GamePid, delay ${StartDelaySeconds}s"
Start-Sleep -Seconds $StartDelaySeconds

if ($null -eq (Get-Process -Id $GamePid -ErrorAction SilentlyContinue)) {
    Write-ArmLog "game exited before injection"
    Write-Output "training_game_exited"
    exit 1
}

foreach ($path in @($voidLog, $pauseLog)) {
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $leaf = [System.IO.Path]::GetFileNameWithoutExtension($path)
        $rotated = Join-Path $dir ("{0}.{1}.log" -f $leaf, $stamp)
        Move-Item -LiteralPath $path -Destination $rotated
        Write-ArmLog "rotated $leaf to $(Split-Path -Leaf $rotated)"
    }
}

if (-not $NoPanel) {
    if (Test-Path -LiteralPath $panelStop) {
        Remove-Item -LiteralPath $panelStop -Force
    }
    $panel = Start-Process -FilePath "powershell.exe" -ArgumentList @(
        "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
        "-ExecutionPolicy", "Bypass", "-File", "`"$panelScript`""
    ) -WindowStyle Hidden -PassThru
    Write-ArmLog "panel started pid=$($panel.Id)"
}

$output = & $startScript -GamePid $GamePid -ScriptPath $probePath `
    -StopPath $stopPath -MaxMinutes $MaxMinutes
Write-ArmLog ("host: " + (($output | Out-String).Trim()))

$voidReady = $false
$pauseReady = $false
for ($index = 0; $index -lt 10; $index++) {
    Start-Sleep -Seconds 2
    if (Test-Path -LiteralPath $voidLog -PathType Leaf) {
        $voidReady = [bool](Select-String -LiteralPath $voidLog `
            -Pattern "event=settle_rollback_hooks_ready" -Quiet `
            -ErrorAction SilentlyContinue)
    }
    if (Test-Path -LiteralPath $pauseLog -PathType Leaf) {
        $pauseReady = [bool](Select-String -LiteralPath $pauseLog `
            -Pattern "event=probe_loaded" -Quiet `
            -ErrorAction SilentlyContinue)
    }
    if ($voidReady -and $pauseReady) {
        break
    }
    if ($null -eq (Get-Process -Id $GamePid -ErrorAction SilentlyContinue)) {
        Write-ArmLog "game gone during load"
        Write-Output "training_game_gone"
        exit 1
    }
}

if ($voidReady -and $pauseReady) {
    Write-ArmLog "training probe loaded pid=$GamePid"
    Write-Output "training_loaded pid=$GamePid void_log=$voidLog"
    exit 0
}

$aborted = $false
if (Test-Path -LiteralPath $voidLog -PathType Leaf) {
    $aborted = [bool](Select-String -LiteralPath $voidLog `
        -Pattern "event=settle_rollback_aborted" -Quiet `
        -ErrorAction SilentlyContinue)
}
Write-ArmLog "load unverified voidReady=$voidReady pauseReady=$pauseReady aborted=$aborted"
Write-Output "training_load_unverified void=$voidReady pause=$pauseReady aborted=$aborted"
exit 3
