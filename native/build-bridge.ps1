$ErrorActionPreference = "Stop"

Write-Host "Compilando modulos nativos de Windows (Audio y Vision)..." -ForegroundColor Cyan

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$binDir = Join-Path $scriptDir "bin"

if (-not (Test-Path $binDir)) {
    New-Item -ItemType Directory -Path $binDir | Out-Null
}

# Buscar csc.exe en .NET Framework 64-bit o 32-bit
$cscCandidates = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)

$cscExe = $null
foreach ($candidate in $cscCandidates) {
    if (Test-Path $candidate) {
        $cscExe = $candidate
        break
    }
}

if (-not $cscExe) {
    Write-Error "No se encontro csc.exe en el sistema para compilar los modulos nativos."
    exit 1
}

# 1. Compilar CristiAudioBridge
$audioSource = Join-Path $scriptDir "CristiAudioBridge.cs"
$audioOut = Join-Path $binDir "CristiAudioBridge.exe"
Write-Host "Compilando CristiAudioBridge..." -ForegroundColor Green
& $cscExe /target:exe /optimize+ /platform:anycpu /out:"$audioOut" "$audioSource"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Fallo la compilacion de CristiAudioBridge (Exit code: $LASTEXITCODE)"
    exit $LASTEXITCODE
}

# 2. Compilar CristiScreenCapturer
$screenSource = Join-Path $scriptDir "CristiScreenCapturer.cs"
$screenOut = Join-Path $binDir "CristiScreenCapturer.exe"
Write-Host "Compilando CristiScreenCapturer..." -ForegroundColor Green
& $cscExe /target:exe /optimize+ /platform:anycpu /r:System.Drawing.dll /out:"$screenOut" "$screenSource"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Fallo la compilacion de CristiScreenCapturer (Exit code: $LASTEXITCODE)"
    exit $LASTEXITCODE
}

Write-Host "Modulos nativos compilados exitosamente:" -ForegroundColor Green
Write-Host " - $audioOut" -ForegroundColor Gray
Write-Host " - $screenOut" -ForegroundColor Gray
