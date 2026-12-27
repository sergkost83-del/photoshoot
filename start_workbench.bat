@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 goto python
py -3 workbench_server.py
goto done
:python
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10+ is required. Install Python and enable PATH.
  goto done
)
python workbench_server.py
:done
echo.
echo Local service stopped. If port 18791 is already in use, open http://127.0.0.1:18791/
pause
