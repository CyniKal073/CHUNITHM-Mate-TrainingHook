param(
    [Parameter(Mandatory = $true)][string]$TargetDir
)

$ErrorActionPreference = "Stop"

$tempRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
$target = [System.IO.Path]::GetFullPath($TargetDir).TrimEnd('\')

if (-not $target.StartsWith($tempRoot + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "refusing to delete outside TEMP: $target"
}
if (-not (Test-Path -LiteralPath $target)) {
    Write-Output "already_gone=$target"
    return
}

Remove-Item -LiteralPath $target -Recurse -Force
Write-Output "removed=$target"
