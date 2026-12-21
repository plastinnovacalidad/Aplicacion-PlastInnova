@echo off
REM Prueba de la consulta libre con IA contra SQL Server (solo lee).
REM Antes: correr db\sqlserver\03_usuario_ia.sql y poner MSSQL_IA_USER y
REM MSSQL_IA_PASSWORD en el .env.
cd /d "%~dp0.."
node scripts\probar_consulta_ia.js
echo.
pause
