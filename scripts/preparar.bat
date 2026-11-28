@echo off
rem Comprueba Node.js, instala dependencias y compila el frontend si hace falta.
rem Lo usan Iniciar_SharkDownloader.bat y Compartir_SharkDownloader.bat.

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
    echo [X] Node.js no esta instalado. Descargalo de https://nodejs.org ^(version 20 o superior^).
    exit /b 1
)

if not exist "backend\node_modules" (
    echo Instalando dependencias del servidor ^(solo la primera vez^)...
    pushd backend
    call npm ci
    if errorlevel 1 ( popd & echo [X] Fallo la instalacion del servidor. & exit /b 1 )
    popd
)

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
