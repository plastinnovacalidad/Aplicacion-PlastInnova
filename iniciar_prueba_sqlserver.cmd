@echo off
REM ==========================================================================
REM  Plast Innova - COPIA DE PRUEBA de la app usando SQL Server
REM
REM  - Usa la base de ensayo de SQL Server (la del .env: MSSQL_*).
REM  - Corre en el puerto 3002: abrir http://localhost:3002
REM  - La app normal (SQLite, la de siempre) puede seguir abierta al mismo tiempo.
REM  - No arranca el bot de WhatsApp ni las tareas automaticas (sincronizacion
REM    con Excel, cierre de lotes ISO, limpieza de obsoletas).
REM  - 17/12/2026: los PDF, imagenes, CSV y Excel que la app guarda en P:
REM    (Formatos y Estadisticas) van a la carpeta local salidas_prueba_sqlserver,
REM    para que la prueba nunca reemplace los archivos reales.
REM  - Para cerrarla: Ctrl + C en esta ventana.
REM ==========================================================================
cd /d "%~dp0"
set MOTOR_BD=sqlserver
REM 18/12/2026: la prueba queda anclada a su base de ensayo aunque el .env
REM cambie a la base de produccion en el corte.
set MSSQL_DATABASE=ensayo_calidad
set PORT=3002
set SIN_WHATSAPP=1
set SIN_TAREAS_AUTOMATICAS=1
set ARCHIVO_SESIONES=sesiones_prueba_sqlserver.json

set SALIDAS=%~dp0salidas_prueba_sqlserver
for %%D in ("Garantias" "1.Registros Caja Roja" "4.Entregas de producto" "6.Inspecciones" "7.Salidas No Conformes" "8.No conformidades" "9.Liberacion de Productos No Conformes" "20.Reporte Informativo") do (
  if not exist "%SALIDAS%\%%~D" mkdir "%SALIDAS%\%%~D"
)
set RUTA_REPORTE_GARANTIAS=%SALIDAS%\Garantias\Reporte Costos de garantias.xlsx
set RUTA_CSV_GARANTIAS=%SALIDAS%\Garantias\garantias.csv
set RUTA_PDF_CAJA_ROJA=%SALIDAS%\1.Registros Caja Roja
set CARPETA_FORMATOS_ENTREGAS=%SALIDAS%\4.Entregas de producto
set CARPETA_PDF_INSPECCIONES=%SALIDAS%\6.Inspecciones
set CARPETA_PDF_SNC=%SALIDAS%\7.Salidas No Conformes
set CARPETA_NOVEDADES_IMAGENES=%SALIDAS%\8.No conformidades
set CARPETA_PDF_LIBERACIONES=%SALIDAS%\9.Liberacion de Productos No Conformes
set CARPETA_INFORMATIVO_IMAGENES=%SALIDAS%\20.Reporte Informativo

echo.
echo  Copia de prueba con SQL Server - http://localhost:3002
echo  Los PDF, imagenes y reportes de prueba quedan en: %SALIDAS%
echo.
node app_circuitos.js
echo.
pause
