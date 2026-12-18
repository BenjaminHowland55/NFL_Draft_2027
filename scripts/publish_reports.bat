@echo off
cd /d "%~dp0.."
set PYTHONIOENCODING=utf-8
python scripts\publish_reports.py
echo.
pause
