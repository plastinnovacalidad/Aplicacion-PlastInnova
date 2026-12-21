@echo off
REM Plast Innova - Corrige las 30 fechas mal escritas de garantias (16/12/2026).
REM Se puede correr con la app encendida. Ver scripts\corregir_fechas_garantias.js
title Plast Innova - Corregir fechas de garantias
cd /d "%~dp0.."
node scripts\corregir_fechas_garantias.js
echo.
pause
