@echo off
REM PauseBite — start the local app server and open it in your browser.
REM Double-click this file, or run it from a terminal. Close the window (or run stop.cmd) to stop.
setlocal
set PORT=8890
set APPDIR=%~dp0

echo Starting PauseBite on http://127.0.0.1:%PORT%
start "" http://127.0.0.1:%PORT%/
python "%APPDIR%serve.py" %PORT%
endlocal
