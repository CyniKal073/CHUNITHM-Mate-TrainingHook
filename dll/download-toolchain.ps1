param(
    [string]$ToolsDir = (Join-Path $env:LOCALAPPDATA "chuni-build-tools"),
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

if ([string]::IsNullOrWhiteSpace($Url)) {
    $release = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/mstorsjo/llvm-mingw/releases/latest" `
        -Headers @{ "User-Agent" = "chuni-build" } -TimeoutSec 30
    $asset = $release.assets | Where-Object { $_.name -match "msvcrt-i686\.zip$" } |
        Select-Object -First 1
    if (-not $asset) {
        throw "no msvcrt-i686 asset in release $($release.tag_name)"
    }
    $Url = $asset.browser_download_url
    Write-Output ("release={0}" -f $release.tag_name)
}

New-Item -ItemType Directory -Path $ToolsDir -Force | Out-Null
$zip = Join-Path $ToolsDir "llvm-mingw-i686.zip"
$dest = Join-Path $ToolsDir "llvm-mingw-i686"

if (-not (Test-Path -LiteralPath (Join-Path $dest "bin\i686-w64-mingw32-clang.exe"))) {
    Write-Output ("downloading {0}" -f $Url)
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    Invoke-WebRequest -Uri $Url -OutFile $zip -TimeoutSec 1800
    $stopwatch.Stop()
    Write-Output ("downloaded bytes={0} seconds={1}" -f
        (Get-Item -LiteralPath $zip).Length,
        [math]::Round($stopwatch.Elapsed.TotalSeconds, 1))

    if (Test-Path -LiteralPath $dest) {
        Remove-Item -LiteralPath $dest -Recurse -Force
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force
}

# The release zip has a versioned top-level folder; resolve the real path.
$clang = Get-ChildItem -LiteralPath $dest -Recurse -Filter "i686-w64-mingw32-clang.exe" `
    -File -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (-not $clang) {
    throw "clang not found under: $dest"
}
Write-Output ("clang={0}" -f $clang)
& $clang --version | Select-Object -First 2
