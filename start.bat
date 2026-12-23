@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title Foundry - Local Studio

echo ==================================================
echo   Foundry - Local Studio (Node.js)
echo ==================================================
echo.

:: Verify Node.js and npm are installed
where node >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Node.js is required to run Foundry.
    echo Install Node.js LTS from https://nodejs.org/ and run start.bat again.
    pause
    exit /b 1
)

where npm >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] npm is required to run Foundry.
    echo Install Node.js LTS from https://nodejs.org/ and run start.bat again.
    pause
    exit /b 1
)

for /f "tokens=*" %%v in ('node -v 2^>^&1') do set "NODE_VER=%%v"
echo Using Node.js !NODE_VER!

:: Install npm dependencies if missing
if not exist "node_modules\.bin\tsx.cmd" (
    echo [1/2] Installing npm dependencies...
    call npm install --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
    echo.
)

:: Build frontend bundle if dist\index.html does not exist yet
if not exist "dist\index.html" (
    echo [1/2] Building production UI into dist\...
    call npm run build
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm run build failed.
        pause
        exit /b 1
    )
    echo.
)

:: Start Ollama if it is not already running
curl -s -o nul http://127.0.0.1:11434/api/version
if !ERRORLEVEL! NEQ 0 (
    where ollama >nul 2>nul
    if !ERRORLEVEL! EQU 0 (
        echo Starting Ollama...
        start "Ollama" /min ollama serve
        set "OLLAMA_UP=0"
        for /l %%i in (1,1,15) do (
            if !OLLAMA_UP! EQU 0 (
                ping -n 2 127.0.0.1 >nul
                curl -s -o nul http://127.0.0.1:11434/api/version && set "OLLAMA_UP=1"
            )
        )
        if !OLLAMA_UP! EQU 0 echo [WARN] Ollama did not respond after 15 seconds.
    ) else (
        echo [WARN] Ollama is not installed or not on PATH.
    )
)

set "NODE_ENV=production"
if "%HOST%"=="" set "HOST=127.0.0.1"
if "%PORT%"=="" set "PORT=3000"
set "OPEN_HOST=!HOST!"
if "!HOST!"=="0.0.0.0" set "OPEN_HOST=127.0.0.1"
if "!HOST!"=="::" set "OPEN_HOST=127.0.0.1"

echo [2/2] Starting Foundry Node backend on http://!HOST!:!PORT! ...
echo.
start "" /b cmd /c "for /l %%i in (1,1,15) do (ping -n 2 127.0.0.1 >nul & curl -s -o nul http://!OPEN_HOST!:!PORT!/ && (start http://!OPEN_HOST!:!PORT! & exit))"
call "node_modules\.bin\tsx.cmd" server.ts
if !ERRORLEVEL! EQU 42 exit /b 0

pause
