@echo off
REM ==========================================================================
REM  Plast Innova - COPIAR DATOS de la app (SQLite) a la base de ensayo de SQL Server
REM
REM  - Antes de usarlo: abrir UNA VEZ iniciar_prueba_sqlserver.cmd y cerrarlo
REM    (asi crea en SQL Server las tablas que falten).
REM  - Borra lo que haya en la base de ensayo y vuelve a copiar todo (--vaciar).
REM  - La base normal (SQLite) solo se lee, no se cambia.
REM  - Al final muestra los conteos SQLite vs SQL Server y deja el detalle en
REM    db\sqlserver\reporte_migracion.txt
REM ==========================================================================
cd /d "%~dp0"
REM 19/12/2026 (auditoria SQL Server): la base queda FIJA en la de ensayo.
REM Sin esto usaba la del .env y, despues del corte (.env en
REM calidad_produccion), este archivo con --vaciar BORRARIA produccion.
set MSSQL_DATABASE=ensayo_calidad
echo.
echo  Copiando datos de SQLite a SQL Server (base de ensayo: %MSSQL_DATABASE%)...
echo.
node db\sqlserver\migrar_a_sqlserver.js --vaciar
echo.
pause
