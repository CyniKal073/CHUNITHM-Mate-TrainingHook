param(
    [string]$ToolchainDir = (Join-Path $env:LOCALAPPDATA "chuni-build-tools\llvm-mingw-i686"),
    [string]$Source = (Join-Path $PSScriptRoot "traininghook_loader.c"),
    [string]$Output = (Join-Path $PSScriptRoot "build\chunithm_traininghook.dll"),
    [switch]$Deploy,
    [string]$BinDir = ""
)

$ErrorActionPreference = "Stop"

$clang = Get-ChildItem -LiteralPath $ToolchainDir -Recurse `
    -Filter "i686-w64-mingw32-clang.exe" -File | Select-Object -First 1
if (-not $clang) {
    throw "32-bit clang not found under $ToolchainDir; run download-toolchain.ps1 first"
}
$bindir32 = $clang.DirectoryName
$objdump = Join-Path $bindir32 "llvm-objdump.exe"

New-Item -ItemType Directory -Path (Split-Path -Parent $Output) -Force | Out-Null

& $clang.FullName `
    -Os -shared -Wall -Wextra `
    -DUNICODE -D_UNICODE `
    -o $Output $Source `
    -luser32 `
    "-Wl,--no-insert-timestamp" `
    "-Wl,--exclude-all-symbols"
if ($LASTEXITCODE -ne 0) {
    throw "compile failed with exit code $LASTEXITCODE"
}

$bytes = [System.IO.File]::ReadAllBytes($Output)
$peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
$machine = [System.BitConverter]::ToUInt16($bytes, $peOffset + 4)
$characteristics = [System.BitConverter]::ToUInt16($bytes, $peOffset + 22)
$isDll = ($characteristics -band 0x2000) -ne 0

Write-Output ("output={0}" -f $Output)
Write-Output ("size={0} bytes" -f $bytes.Length)
Write-Output ("machine=0x{0:x4} ({1})" -f $machine, $(if ($machine -eq 0x014c) { "i386" } else { "NOT i386" }))
Write-Output ("dll_flag={0}" -f $isDll)

if (Test-Path -LiteralPath $objdump) {
    $imports = & $objdump -p $Output |
        Select-String -Pattern "^\s+DLL Name:" |
        ForEach-Object { $_.Line.Trim() }
    Write-Output ("imports={0}" -f ($imports -join "; "))
}

if ($machine -ne 0x014c) {
    throw "wrong machine type: 0x{0:x4}" -f $machine
}

if ($Deploy) {
    if ([string]::IsNullOrWhiteSpace($BinDir)) {
        throw "-Deploy 需要显式指定 -BinDir（游戏 bin 目录的绝对路径）"
    }
    $target = Join-Path $BinDir "chunithm_traininghook.dll"
    if (Test-Path -LiteralPath $target) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $backup = Join-Path $BinDir ("chunithm_traininghook.{0}.bak.dll" -f $stamp)
        Copy-Item -LiteralPath $target -Destination $backup
        Write-Output ("backup={0}" -f $backup)
    }
    Copy-Item -LiteralPath $Output -Destination $target -Force
    $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    Write-Output ("deployed={0}" -f $target)
    Write-Output ("sha256={0}" -f $hash)
}
