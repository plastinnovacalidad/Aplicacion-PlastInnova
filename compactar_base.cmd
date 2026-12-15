@echo off
REM ==========================================================================
REM  Plast Innova - Compactar la base de datos (11/12/2026)
REM
REM  Quita el espacio vacio de db\base_datos.db (los datos no cambian).
REM  Antes saca una copia en db\respaldos\antes_compactar_<fecha>.db.
REM  Hay que cerrar la app primero; si esta encendida, no hace nada.
REM ==========================================================================
title Plast Innova - Compactar base
setlocal EnableExtensions
set "PUERTO=3001"
cd /d "%~dp0"

netstat -ano | findstr /r /c:":%PUERTO% .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  La app esta encendida. Cierra la ventana "Plast Innova - App" y vuelve
  echo  a abrir este archivo.
  echo.
  pause
  exit /b 1
)

echo.
echo  Compactando la base de datos...
echo.
node scripts\compactar_base.js
echo.
echo  Ya puedes volver a abrir la app con iniciar_app.cmd
echo.
pause
endlocal
