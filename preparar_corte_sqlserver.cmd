@echo off
REM ==========================================================================
REM  Plast Innova - PREPARAR EL CORTE A SQL SERVER (19/12/2026, auditoria)
REM
REM  Deja la base de produccion de SQL Server (calidad_produccion) con el
REM  esquema al dia y los datos ACTUALES de SQLite. No cambia el .env ni
REM  arranca la app: eso se hace a mano al final (ver los pasos que muestra).
REM
REM  Pasos, en orden (si uno falla, se detiene y no sigue):
REM    1. Revisa que la app de SQLite (puerto 3001) este CERRADA.
REM    2. Respaldo fresco de SQLite (scripts\respaldar_base.js).
REM    3. Prepara el esquema de calidad_produccion: corre las migraciones de
REM       arranque (crea tablas y columnas nuevas, p. ej. la tabla de lotes).
REM    4. Copia TODOS los datos de SQLite a calidad_produccion (--vaciar:
REM       borra lo que tenia y vuelve a cargar). Si alguna tabla queda
REM       DIFERENTE o NO CARGADA, se detiene: NO hacer el corte.
REM    5. Vuelve a correr las migraciones (no deberian cambiar nada).
REM
REM  La base SQLite solo se lee. calidad_produccion SI se reemplaza.
REM ==========================================================================
title Plast Innova - Preparar corte a SQL Server
setlocal EnableExtensions
cd /d "%~dp0"

set "BASE_PROD=calidad_produccion"
set "PUERTO=3001"

echo.
echo  Este proceso BORRA y vuelve a cargar la base de SQL Server "%BASE_PROD%"
echo  con los datos actuales de la app (SQLite). La app debe estar CERRADA.
echo.
set "CONFIRMA="
set /p CONFIRMA= Escribe SI para continuar: 
if /I not "%CONFIRMA%"=="SI" (
  echo.
  echo  Cancelado. No se cambio nada.
  goto fin_error
)

REM --- 1. La app de SQLite debe estar cerrada -----------------------------
netstat -ano | findstr /r /c:":%PUERTO% .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  La app sigue encendida en el puerto %PUERTO%. Cierrala primero
  echo  ^(ventana "Plast Innova - App"^) y vuelve a abrir este archivo.
  goto fin_error
)

REM --- 2. Respaldo fresco de SQLite --------------------------------------
echo.
echo  [1/4] Respaldo de SQLite...
set "MOTOR_BD=sqlite"
node scripts\respaldar_base.js
if errorlevel 1 (
  echo.
  echo  El respaldo de SQLite fallo. No se sigue.
  goto fin_error
)

REM --- 3. Esquema al dia en la base de produccion -------------------------
echo.
echo  [2/4] Preparando el esquema de %BASE_PROD%...
set "MOTOR_BD=sqlserver"
set "MSSQL_DATABASE=%BASE_PROD%"
set "SIN_WHATSAPP=1"
set "SIN_TAREAS_AUTOMATICAS=1"
node scripts\preparar_esquema_sqlserver.js
if errorlevel 1 (
  echo.
  echo  No se pudo preparar el esquema de %BASE_PROD%. No se sigue.
  goto fin_error
)

REM --- 4. Copia de los datos ----------------------------------------------
echo.
echo  [3/4] Copiando los datos de SQLite a %BASE_PROD%...
node db\sqlserver\migrar_a_sqlserver.js --vaciar
if errorlevel 1 (
  echo.
  echo  La copia NO quedo completa ^(tablas DIFERENTES o NO CARGADAS^).
  echo  Revisa db\sqlserver\reporte_migracion.txt. NO hagas el corte.
  goto fin_error
)

REM --- 5. Pasada final de migraciones -------------------------------------
echo.
echo  [4/4] Revision final del esquema...
node scripts\preparar_esquema_sqlserver.js
if errorlevel 1 (
  echo.
  echo  La revision final fallo. Revisa los mensajes. NO hagas el corte.
  goto fin_error
)

echo.
echo  ============================================================
echo   LISTO: %BASE_PROD% tiene el esquema al dia y los datos de hoy.
echo   Revisa los conteos en db\sqlserver\reporte_migracion.txt.
echo.
echo   Para hacer el corte:
echo     1. En el .env cambia:  MOTOR_BD=sqlserver
echo                            MSSQL_DATABASE=%BASE_PROD%
echo     2. Abre iniciar_app_sqlserver.cmd
echo   NO abras iniciar_app.cmd ^(SQLite^) despues de esto: los datos
echo   nuevos quedarian en la base equivocada.
echo  ============================================================
echo.
endlocal
pause
exit /b 0

:fin_error
echo.
endlocal
pause
exit /b 1
