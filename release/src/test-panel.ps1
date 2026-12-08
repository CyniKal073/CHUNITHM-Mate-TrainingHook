param(
    [Parameter(Mandatory = $true)][string]$Panel,
    [Parameter(Mandatory = $true)][string]$Root,
    [int]$WaitSeconds = 6
)

$stdout = Join-Path $env:TEMP "panel_test_out.txt"
$stderr = Join-Path $env:TEMP "panel_test_err.txt"
Remove-Item -LiteralPath $stdout, $stderr -Force -ErrorAction SilentlyContinue

$startArgs = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", ('"' + $Panel + '"'),
    "-Root", ('"' + $Root + '"')
)

$process = Start-Process -FilePath "powershell.exe" -ArgumentList $startArgs `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
Start-Sleep -Seconds $WaitSeconds

if ($process.HasExited) {
    Write-Output "panel alive=False exit=$($process.ExitCode)"
} else {
    Write-Output "panel alive=True pid=$($process.Id)"
}

if (Test-Path -LiteralPath $stderr) {
    $text = Get-Content -LiteralPath $stderr -Raw -ErrorAction SilentlyContinue
    if ($text) {
        Write-Output "--- stderr ---"
        Write-Output $text
    }
}
