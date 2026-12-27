@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 goto python
py -3 workbench_control.py restart
set "rc=%errorlevel%"
goto done
:python
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10+ is required.
  set "rc=1"
  goto done
)
python workbench_control.py restart
set "rc=%errorlevel%"
:done
echo.
pause
exit /b %rc%
