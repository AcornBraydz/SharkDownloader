@echo off
title Shark Downloader - Centro de Control
color 0B

echo ===================================================
echo       SHARK DOWNLOADER (Local y Publico)
echo ===================================================
echo.
cd backend

echo 1. Abriendo tu navegador...
start http://localhost:3001

echo.
echo 2. Encendiendo el motor interno y enlace publico...
echo.
echo ===================================================
echo [!] IMPORTANTE: Para salir y limpiar todo
echo     correctamente, NO CIERRES la ventana de golpe.
echo     Presiona Ctrl + C en esta ventana y luego 'S'
echo     para confirmar.
echo ===================================================
echo.

set NODE_ENV=production
node server.js
