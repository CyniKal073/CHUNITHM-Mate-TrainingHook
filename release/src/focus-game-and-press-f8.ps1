param(
    [int]$Key = 0x77,
    [string]$RuntimeDir = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RuntimeDir)) {
    $RuntimeDir = Join-Path $env:LOCALAPPDATA "CHUNITHM-TrainingHook"
}
$statePath = Join-Path $RuntimeDir "training_panel_state.txt"

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrainingFocus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@

function Get-Visible {
    if (-not (Test-Path -LiteralPath $statePath)) {
        return "?"
    }
    $text = [System.IO.File]::ReadAllText($statePath)
    if ($text -match "visible=(\d)") {
        return $Matches[1]
    }
    return "?"
}

function Send-F8 {
    [TrainingFocus]::keybd_event([byte]$Key, 0x41, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 120
    [TrainingFocus]::keybd_event([byte]$Key, 0x41, 2, [UIntPtr]::Zero)
}

$game = Get-Process -Name chusanApp -ErrorAction Stop | Select-Object -First 1
$gameWindow = $game.MainWindowHandle
$previous = [TrainingFocus]::GetForegroundWindow()
Write-Output ("game_window=0x{0:x}" -f [int64]$gameWindow)
Write-Output ("previous_window=0x{0:x}" -f [int64]$previous)
Write-Output "visible_before=$(Get-Visible)"

$ok = [TrainingFocus]::SetForegroundWindow($gameWindow)
Start-Sleep -Milliseconds 500
$foreground = [TrainingFocus]::GetForegroundWindow()
Write-Output ("foreground_after_focus=0x{0:x}" -f [int64]$foreground)
Write-Output "set_foreground_result=$ok"

if ($foreground -ne $gameWindow) {
    Write-Output "focus_failed=true"
    return
}

Send-F8
Start-Sleep -Milliseconds 1500
Write-Output "visible_after_press1=$(Get-Visible)"

Send-F8
Start-Sleep -Milliseconds 1500
Write-Output "visible_after_press2=$(Get-Visible)"

if ($previous -ne [IntPtr]::Zero) {
    [TrainingFocus]::SetForegroundWindow($previous) | Out-Null
    Start-Sleep -Milliseconds 300
    $restored = [TrainingFocus]::GetForegroundWindow()
    Write-Output ("foreground_restored=0x{0:x}" -f [int64]$restored)
}
