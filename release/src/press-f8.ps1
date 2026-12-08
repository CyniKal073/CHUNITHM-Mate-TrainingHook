param(
    [int]$Key = 0x77,
    [int]$HoldMs = 80
)

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrainingKeySend {
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@

function Get-ForegroundPid {
    $handle = [TrainingKeySend]::GetForegroundWindow()
    $processId = [uint32]0
    [TrainingKeySend]::GetWindowThreadProcessId($handle, [ref]$processId) | Out-Null
    return [int]$processId
}

$before = Get-ForegroundPid
Write-Output "foreground_pid_before=$before"

[TrainingKeySend]::keybd_event([byte]$Key, 0x41, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds $HoldMs
[TrainingKeySend]::keybd_event([byte]$Key, 0x41, 2, [UIntPtr]::Zero)

Start-Sleep -Milliseconds 300
Write-Output "foreground_pid_after=$(Get-ForegroundPid)"
