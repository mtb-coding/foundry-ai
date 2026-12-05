@echo off
setlocal EnableDelayedExpansion
title Foundry - Local Ollama Studio

echo ==================================================
echo   Foundry - Local Ollama Studio (Python 3.13)
echo ==================================================
echo.

:: Detect python or Windows py launcher
set "PY_CMD="
where python >nul 2>nul
if !ERRORLEVEL! EQU 0 (
    set "PY_CMD=python"
) else (
    where py >nul 2>nul
    if !ERRORLEVEL! EQU 0 (
        set "PY_CMD=py -3"
    )
)

if "!PY_CMD!"=="" (
    echo [ERROR] Python 3.13 is required to run the local backend.
    echo Install Python from https://www.python.org/downloads/ and check "Add Python to PATH".
    pause
    exit /b 1
)

for /f "tokens=*" %%v in ('!PY_CMD! --version 2^>^&1') do set "PY_VER=%%v"
echo Using !PY_VER!

:: Build frontend bundle if dist\index.html does not exist yet
if not exist "dist\index.html" (
    echo [1/2] First-time setup: building frontend bundle...
    where npm >nul 2>nul
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] Node.js / npm is required once to build dist\index.html.
        echo Install Node.js LTS from https://nodejs.org/ and run start.bat again.
        pause
        exit /b 1
    )

    if not exist "node_modules\.bin\vite.cmd" (
        echo Installing npm dependencies...
        call npm install --legacy-peer-deps
        if !ERRORLEVEL! NEQ 0 (
            echo [ERROR] npm install failed.
            pause
            exit /b 1
        )
    )

    echo Building production UI into dist\...
    call npm run build
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm run build failed.
        pause
        exit /b 1
    )
    echo.
)

echo [2/2] Starting Foundry Python backend on http://127.0.0.1:3000 ...
echo Make sure Ollama is running locally (ollama serve).
echo.
!PY_CMD! backend.py

pause
