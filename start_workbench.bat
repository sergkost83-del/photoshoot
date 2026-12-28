@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 goto python
py -3 "%~dp0workbench_launch.py"
goto done
:python
python "%~dp0workbench_launch.py"
:done
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
