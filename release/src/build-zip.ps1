param(
    [Parameter(Mandatory = $true)][string]$SourceDir,
    [Parameter(Mandatory = $true)][string]$ZipPath,
    [switch]$IncludeBaseDirectory
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path -LiteralPath $ZipPath) {
    Remove-Item -LiteralPath $ZipPath -Force
}

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $SourceDir,
    $ZipPath,
    [System.IO.Compression.CompressionLevel]::SmallestSize,
    [bool]$IncludeBaseDirectory)
$stopwatch.Stop()

$zip = Get-Item -LiteralPath $ZipPath
$seconds = [math]::Round($stopwatch.Elapsed.TotalSeconds, 1)
Write-Output ("zip={0}" -f $zip.FullName)
Write-Output ("bytes={0}" -f $zip.Length)
Write-Output ("elapsed_s={0}" -f $seconds)
