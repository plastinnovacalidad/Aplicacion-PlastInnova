@echo off
REM ==========================================================================
REM  Plast Innova - Respaldo diario programado (18/12/2026)
REM
REM  Lo corre el Programador de tareas todos los dias a las 6:30 a. m.
REM  NO cierra la app: la copia se hace con la aplicacion encendida
REM  (SQLite usa VACUUM INTO y SQL Server usa BACKUP DATABASE, los dos
REM  funcionan con usuarios conectados).
REM
REM  Hace lo mismo que reinicio_diario.cmd en la parte de respaldo:
REM   1. Copia la base (db\respaldos\diario o diario_sqlserver segun
REM      MOTOR_BD del .env) y otra igual en la red (P:).
REM   2. Copia las firmas/imagenes de M-2 (<CARPETA_FORMATOS_ENTREGAS>\base64).
REM   3. Borra solo las copias diarias de mas de 30 dias que crea el script.
REM  Todo queda anotado en db\respaldos\diario\registro.log
REM
REM  Tambien se puede abrir a mano con doble clic.
REM ==========================================================================
title Plast Innova - Respaldo diario
setlocal EnableExtensions
cd /d "%~dp0"
if not exist "db\respaldos\diario" mkdir "db\respaldos\diario"
set "REGISTRO=db\respaldos\diario\registro.log"
echo.>> "%REGISTRO%"
echo [%DATE% %TIME%] Respaldo diario programado: inicio>> "%REGISTRO%"
node scripts\respaldar_base.js >> "%REGISTRO%" 2>&1
if errorlevel 1 (
  echo [%DATE% %TIME%] Respaldo diario FALLO (revisar el detalle arriba)>> "%REGISTRO%"
  echo  El respaldo fallo. Revisa db\respaldos\diario\registro.log
) else (
  echo [%DATE% %TIME%] Respaldo diario OK>> "%REGISTRO%"
  echo  Respaldo listo.
)
endlocal
