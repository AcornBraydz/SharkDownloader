param([string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
if (!$OutputDirectory) { $OutputDirectory = $projectDir }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$webViewVersion = '1.0.3912.50'
$runtimeDir = Join-Path $OutputDirectory 'desktop\runtime'
$packageDir = Join-Path $env:LOCALAPPDATA "SharkDownloader\Build\webview2-$webViewVersion"
$dllDir = Join-Path $packageDir 'package\lib\net462'

if (!(Test-Path -LiteralPath (Join-Path $dllDir 'Microsoft.Web.WebView2.WinForms.dll'))) {
    New-Item -ItemType Directory -Path $packageDir -Force | Out-Null
    $archive = Join-Path $packageDir 'webview2.zip'
    $packageUrl = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$webViewVersion/microsoft.web.webview2.$webViewVersion.nupkg"
    Invoke-WebRequest -Uri $packageUrl -OutFile $archive
    Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $packageDir 'package') -Force
}

New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
$references = @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll')
foreach ($dll in $references) {
    Copy-Item -LiteralPath (Join-Path $dllDir $dll) -Destination $runtimeDir -Force
}
Copy-Item -LiteralPath (Join-Path $packageDir 'package\runtimes\win-x64\native\WebView2Loader.dll') -Destination $runtimeDir -Force
foreach ($notice in @('LICENSE.txt', 'NOTICE.txt')) {
    Copy-Item -LiteralPath (Join-Path $packageDir "package\$notice") -Destination (Join-Path $runtimeDir "WebView2-$notice") -Force
}

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$program = Join-Path $OutputDirectory 'Shark Downloader.exe'
$icon = Join-Path $PSScriptRoot 'Shark.ico'
$sdkRefs = $references | ForEach-Object { '/reference:' + (Join-Path $runtimeDir $_) }
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 `
    /reference:System.Drawing.dll /reference:System.Net.Http.dll /reference:System.Windows.Forms.dll @sdkRefs `
    "/out:$program" "/win32icon:$icon" (Join-Path $PSScriptRoot 'SharkDownloader.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'SharkDownloader.exe.config') -Destination "$program.config" -Force
Write-Output $program
