@echo off
chcp 65001 >nul
setlocal
set "PYTHONUTF8=1"
pushd "%~dp0"
where py >nul 2>nul
if not errorlevel 1 (
  py -3 "%~dp0assemble_cinema.py" %*
  goto result
)
where python >nul 2>nul
if not errorlevel 1 (
  python "%~dp0assemble_cinema.py" %*
  goto result
)
echo Python 3.10+ not found. Install Python and run again.
set "RET=1"
goto finish
:result
set "RET=%ERRORLEVEL%"
:finish
popd
if not "%RET%"=="0" echo Render stopped. Read the error above. Existing output has not been replaced.
pause
exit /b %RET%
