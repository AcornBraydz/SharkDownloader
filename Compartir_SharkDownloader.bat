@echo off
setlocal
title Shark Downloader - Compartir con enlace publico
color 0B
cd /d "%~dp0"

echo ===================================================
echo       SHARK DOWNLOADER (enlace publico)
echo ===================================================
echo.
echo  Cualquiera con el enlace Y la contrasena podra usar
echo  tu computadora y tu conexion para descargar.
echo  Compartelo solo con gente de confianza.
echo.

where cloudflared >nul 2>nul
if errorlevel 1 (
    echo [X] Falta "cloudflared" para crear el enlace publico.
    echo     Instalalo con este comando y vuelve a abrir este archivo:
    echo.
    echo         winget install --id Cloudflare.cloudflared
    echo.
    goto :fin
)

call "%~dp0scripts\preparar.bat"
if errorlevel 1 goto :fin

:pedir
echo.
echo Usa solo letras, numeros y guiones: sin espacios ni simbolos.
set "ACCESS_PASSWORD="
set /p "ACCESS_PASSWORD=Escribe una contrasena para tus amigos (minimo 8 caracteres): "
if not defined ACCESS_PASSWORD goto :pedir
powershell -NoProfile -NonInteractive -Command "if ($env:ACCESS_PASSWORD -cnotmatch '\A[A-Za-z0-9-]{8,}\z') { exit 1 }"
if errorlevel 1 (
    echo La contrasena debe tener al menos 8 letras, numeros o guiones.
    goto :pedir
)

echo.
echo ===================================================
echo  Al abrir el enlace, el navegador pedira usuario y
echo  contrasena: el usuario puede ser cualquiera.
echo  Para cerrar: Ctrl + C y luego S.
echo ===================================================
echo.

set NODE_ENV=production
set OPEN_BROWSER=1
set ENABLE_TUNNEL=1
cd backend
node server.js
goto :fin

:fin
echo.
pause
