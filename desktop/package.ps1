param([string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
if (!$OutputDirectory) { $OutputDirectory = Join-Path $projectDir 'dist' }
$output = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$tempRoot = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName
$staging = (New-Item -ItemType Directory -Path (Join-Path $tempRoot ("SharkDownloader-" + [Guid]::NewGuid().ToString('N')))).FullName

try {
    $frontend = Join-Path $projectDir 'frontend'
    & npm.cmd ci --prefix $frontend --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'No se pudieron instalar las dependencias del frontend.' }
    & npm.cmd run build --prefix $frontend
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo compilar el frontend.' }

    & (Join-Path $PSScriptRoot 'build.ps1') -OutputDirectory $staging
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo compilar el ejecutable.' }

    foreach ($directory in @('backend', 'frontend', 'scripts')) {
        New-Item -ItemType Directory -Path (Join-Path $staging $directory) | Out-Null
    }
    foreach ($item in @('server.js', 'package.json', 'package-lock.json', 'src', 'scripts')) {
        Copy-Item -LiteralPath (Join-Path $projectDir "backend\$item") -Destination (Join-Path $staging 'backend') -Recurse
    }
    Copy-Item -LiteralPath (Join-Path $frontend 'dist') -Destination (Join-Path $staging 'frontend') -Recurse
    Copy-Item -LiteralPath (Join-Path $projectDir 'scripts\preparar.bat') -Destination (Join-Path $staging 'scripts')
    Copy-Item -LiteralPath (Join-Path $projectDir 'README.md') -Destination $staging

    $archive = Join-Path $output 'Shark-Downloader-Windows-x64.zip'
    Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $archive -Force
    Write-Output $archive
}
finally {
    $resolved = (Resolve-Path -LiteralPath $staging).Path
    if ((Split-Path -Parent $resolved) -eq $tempRoot.TrimEnd('\') -and
        (Split-Path -Leaf $resolved) -match '^SharkDownloader-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
