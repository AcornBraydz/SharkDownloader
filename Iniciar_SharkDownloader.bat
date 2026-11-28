@echo off
setlocal
title Shark Downloader - Uso local
color 0B
cd /d "%~dp0"

echo ===================================================
echo       SHARK DOWNLOADER (solo en esta computadora)
echo ===================================================
echo.

call "%~dp0scripts\preparar.bat"
if errorlevel 1 goto :fin

echo.
echo ===================================================
echo  Para cerrar: presiona Ctrl + C en esta ventana y
echo  luego S para confirmar. Asi se limpian los
echo  archivos temporales correctamente.
echo ===================================================
echo.

set NODE_ENV=production
set OPEN_BROWSER=1
cd backend
node server.js

:fin
echo.
pause
