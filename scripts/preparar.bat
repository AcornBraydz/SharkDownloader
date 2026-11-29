@echo off
rem Comprueba Node.js, instala dependencias y compila el frontend si hace falta.
rem Lo usan Shark Downloader.exe y Compartir_SharkDownloader.bat.

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
    echo [X] Node.js no esta instalado. Descarga Node.js LTS de https://nodejs.org.
    exit /b 1
)

if not exist "backend\node_modules\express\package.json" goto :install_backend
if not exist "backend\node_modules\ffmpeg-static\ffmpeg.exe" goto :install_backend
if not exist "backend\node_modules\yt-dlp-exec\bin\yt-dlp.exe" goto :install_backend
goto :frontend

:install_backend
echo Instalando dependencias del servidor ^(solo la primera vez^)...
call npm ci --prefix backend --omit=dev --ignore-scripts --no-audit --no-fund
if errorlevel 1 ( echo [X] Fallo la instalacion del servidor. & exit /b 1 )
call npm rebuild --prefix backend canvas ffmpeg-static
if errorlevel 1 ( echo [X] Fallo la instalacion de FFmpeg o canvas. & exit /b 1 )
setlocal
set "YOUTUBE_DL_HOST=https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
node backend\node_modules\yt-dlp-exec\scripts\postinstall.js
endlocal
"backend\node_modules\yt-dlp-exec\bin\yt-dlp.exe" --version
if errorlevel 1 ( echo [X] Fallo la instalacion de yt-dlp. & exit /b 1 )
if not exist "backend\node_modules\ffmpeg-static\ffmpeg.exe" (
    echo [X] No se encontro el binario de FFmpeg.
    exit /b 1
)

:frontend
if not exist "frontend\dist\index.html" (
    if not exist "frontend\node_modules" (
        echo Instalando dependencias de la interfaz ^(solo la primera vez^)...
        pushd frontend
        call npm ci
        if errorlevel 1 ( popd & echo [X] Fallo la instalacion de la interfaz. & exit /b 1 )
        popd
    )
    echo Compilando la interfaz...
    pushd frontend
    call npm run build
    if errorlevel 1 ( popd & echo [X] Fallo la compilacion de la interfaz. & exit /b 1 )
    popd
)

exit /b 0
