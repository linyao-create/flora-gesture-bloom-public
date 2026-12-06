@echo off
cd /d "%~dp0"
where py >nul 2>&1
if not errorlevel 1 (
  py -3 -c "import sys; sys.exit(sys.version_info < (3, 9))" >nul 2>&1
  if not errorlevel 1 (
    py -3 serve.py --open-browser
    goto end
  )
)
where python >nul 2>&1
if not errorlevel 1 (
  python -c "import sys; sys.exit(sys.version_info < (3, 9))" >nul 2>&1
  if not errorlevel 1 (
    python serve.py --open-browser
    goto end
  )
)
echo Python 3.9 or newer was not found. Install Python from python.org and try again.
:end
pause
