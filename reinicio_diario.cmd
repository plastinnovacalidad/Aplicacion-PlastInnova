@echo off
REM ==========================================================================
REM  Plast Innova - Reinicio diario de la app (17/12/2026, pedido por Julio)
REM
REM  El equipo ya no se apaga: queda como servidor. Esta tarea reemplaza a
REM  apagar_equipo.cmd. Pensada para las 6:30 a. m. (cuando ya llega gente
REM  que puede revisar si algo falla). 21/12/2026: no hay tarea programada
REM  de reinicio (el equipo permanece encendido); si se usa, se abre a mano
REM  con doble clic.
REM
REM  Que hace (sin apagar el computador):
REM   1. Cierra la app (la ventana "Plast Innova - App", su servidor y el
REM      Chrome del bot de WhatsApp).
REM   2. Hace la copia de respaldo diaria de la base de datos en
REM      db\respaldos\diario\ y otra igual en la red (P:), y borra las de
REM      mas de 30 dias (scripts\respaldar_base.js, el mismo de antes).
REM   3. Vuelve a abrir la app con iniciar_app_sqlserver.cmd en su propia ventana.
REM  Todo queda anotado en db\respaldos\diario\registro.log
REM
REM  En el Programador de tareas: "Ejecutar solo cuando el usuario haya
REM  iniciado sesion", para que la ventana de la app se vea (ahi sale el
REM  codigo QR de WhatsApp si hace falta).
REM ==========================================================================
title Plast Innova - Reinicio diario
setlocal EnableExtensions

set "PUERTO=3001"
cd /d "%~dp0"
if not exist "db\respaldos\diario" mkdir "db\respaldos\diario"
set "REGISTRO=db\respaldos\diario\registro.log"
echo.>> "%REGISTRO%"
echo [%DATE% %TIME%] Reinicio diario: inicio>> "%REGISTRO%"
echo  Carpeta de la app: %CD%

REM --- 1. Cerrar la app ----------------------------------------------------
echo.
echo  Cerrando la app...
REM Primero la ventana de iniciar_app_sqlserver.cmd (si no, la volveria a levantar).
taskkill /fi "WINDOWTITLE eq Plast Innova - App*" /t /f >nul 2>nul
REM Por si se abrio de otra forma (npm start, etc.): lo que ocupe el puerto.
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%PUERTO% .*LISTENING"') do (
  taskkill /pid %%P /t /f >nul 2>nul
)
REM Esperar a que el puerto quede libre (hasta 60 s).
set /a ESPERA=0
:esperar_puerto
timeout /t 5 /nobreak >nul
netstat -ano | findstr /r /c:":%PUERTO% .*LISTENING" >nul
if errorlevel 1 goto puerto_libre
set /a ESPERA+=1
if %ESPERA% GEQ 12 (
  echo  El puerto %PUERTO% sigue ocupado. Se sigue igual.
  echo [%DATE% %TIME%] Aviso: el puerto %PUERTO% seguia ocupado despues de cerrar la app>> "%REGISTRO%"
  goto puerto_libre
)
goto esperar_puerto
:puerto_libre

REM --- 2. Copia de respaldo de la base -------------------------------------
echo.
echo  Haciendo la copia de respaldo de la base de datos...
node scripts\respaldar_base.js >> "%REGISTRO%" 2>&1
if errorlevel 1 (
  echo  La copia de respaldo fallo. Revisa %REGISTRO%
  echo [%DATE% %TIME%] La copia de respaldo FALLO>> "%REGISTRO%"
) else (
  echo  Copia de respaldo lista.
)

REM --- 3. Volver a abrir la app --------------------------------------------
echo.
echo  Abriendo la app...
start "Plast Innova - App" "%~dp0iniciar_app_sqlserver.cmd"
echo [%DATE% %TIME%] Reinicio diario: app abierta de nuevo>> "%REGISTRO%"
echo  Listo. Esta ventana se cierra sola.
timeout /t 10 >nul
endlocal
