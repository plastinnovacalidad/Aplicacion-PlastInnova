@echo off
REM ==========================================================================
REM  Plast Innova - Arranque de la app de PRODUCCION sobre SQL Server
REM  (en produccion desde el corte del 21/12/2026)
REM
REM  Es igual a iniciar_app.cmd (mismo puerto 3001, mismas carpetas reales de
REM  P:, mismo WhatsApp, mismas tareas automaticas, mismas sesiones, mismo
REM  reintento si se cae), con dos diferencias:
REM    - MOTOR_BD=sqlserver        (en vez de SQLite)
REM    - MSSQL_DATABASE=calidad_produccion  (la base de produccion en SQL Server)
REM
REM  Uso diario: doble clic en este archivo, o "npm start" en la carpeta
REM  (el .env tambien apunta a SQL Server y al puerto 3001). Si el 3001 ya
REM  esta ocupado, no abre una segunda app.
REM
REM  Para volver a SQLite: cerrar esta ventana, cambiar el .env a
REM  MOTOR_BD=sqlite y MSSQL_DATABASE=ensayo_calidad, y abrir iniciar_app.cmd.
REM ==========================================================================
title Plast Innova - App SQL Server
setlocal EnableExtensions

set "MOTOR_BD=sqlserver"
set "MSSQL_DATABASE=calidad_produccion"
set "PUERTO=3001"
set "UNIDAD_RED=P:\1. Equipo Produccion"

REM La app corre desde la carpeta donde esta este archivo.
cd /d "%~dp0"
if not exist "app_circuitos.js" (
  echo.
  echo  No se encontro app_circuitos.js en %CD%
  echo.
  pause
  exit /b 1
)

REM --- 1. Esperar la unidad P: (hasta 5 minutos, luego arranca igual) ------
set /a INTENTOS=0
:esperar_red
if exist "%UNIDAD_RED%\" goto red_lista
set /a INTENTOS+=1
if %INTENTOS% GEQ 30 (
  echo.
  echo  La unidad P: no conecto en 5 minutos. La app arranca igual, pero las
  echo  fotos, planos y Excel que estan en P: no se veran hasta que conecte.
  echo.
  goto red_lista
)
echo  Esperando la conexion con la unidad P: ... intento %INTENTOS% de 30
timeout /t 10 /nobreak >nul
goto esperar_red

:red_lista
echo  Carpeta de la app: %CD%
echo  Motor: SQL Server   Base: %MSSQL_DATABASE%   Puerto: %PUERTO%

REM --- 2. No abrir una segunda app ------------------------------------------
netstat -ano | findstr /r /c:":%PUERTO% .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  La app ya esta encendida en el puerto %PUERTO%. No se abre otra.
  echo  Si la encendida es la de SQLite, cierrala primero para hacer el corte.
  echo.
  timeout /t 15 >nul
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  No se encontro Node.js en este equipo. Instala Node.js y vuelve a intentar.
  echo.
  pause
  exit /b 1
)

REM --- 3 y 4. Arrancar y volver a levantar si se cae ------------------------
:arrancar
echo.
echo  ============================================================
echo   Iniciando la app (SQL Server) - %DATE% %TIME%
echo  ============================================================
node app_circuitos.js
set "CODIGO=%ERRORLEVEL%"
if "%CODIGO%"=="0" (
  echo.
  echo  La app se cerro normalmente.
  goto fin
)
echo.
echo  La app se detuvo con un error (codigo %CODIGO%). Se vuelve a iniciar en 15 segundos...
echo  Para no reiniciarla, cierra esta ventana.
timeout /t 15 /nobreak >nul
goto arrancar

:fin
endlocal
