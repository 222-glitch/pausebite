@echo off
REM PauseBite — stop the local app server started by run.cmd (port 8890).
setlocal
set PORT=8890
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:"LISTENING" ^| findstr ":%PORT% "') do (
  echo Stopping PID %%p on port %PORT%
  taskkill /PID %%p /F >nul 2>&1
)
echo PauseBite server stopped.
endlocal
