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

:: Install npm dependencies if missing (always include devDependencies for tsx & vite)
set "HAS_TSX=0"
if exist "node_modules\.bin\tsx.cmd" set "HAS_TSX=1"
if exist "node_modules\tsx\dist\cli.mjs" set "HAS_TSX=1"

if "!HAS_TSX!"=="0" (
    echo [1/2] Installing npm dependencies...
    call npm install --include=dev --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
    set "HAS_TSX=0"
    if exist "node_modules\.bin\tsx.cmd" set "HAS_TSX=1"
    if exist "node_modules\tsx\dist\cli.mjs" set "HAS_TSX=1"
    if "!HAS_TSX!"=="0" (
        echo [ERROR] tsx is still missing after npm install.
        echo Check your npm config ^(e.g. omit=dev or production=true^) and run: npm install --include=dev --legacy-peer-deps
        pause
        exit /b 1
    )
    echo.
)

:: Build frontend bundle if dist\index.html does not exist yet
if not exist "dist\index.html" (
    if not exist "node_modules\.bin\vite.cmd" if not exist "node_modules\vite\bin\vite.js" (
        echo [1/2] Installing build dependencies...
        call npm install --include=dev --legacy-peer-deps
        if !ERRORLEVEL! NEQ 0 (
            echo [ERROR] npm install failed.
            pause
            exit /b 1
        )
    )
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

set "OPEN_FLAG=%TEMP%\foundry-wait-%RANDOM%-%RANDOM%.flag"
echo waiting>"!OPEN_FLAG!"

echo [2/2] Starting Foundry Node backend on http://!HOST!:!PORT! ...
echo.
start "" /b cmd /q /c "for /l %%i in (1,1,15) do if exist "!OPEN_FLAG!" (ping -n 2 127.0.0.1 >nul & if exist "!OPEN_FLAG!" (curl -s -o nul http://!OPEN_HOST!:!PORT!/ && (del /f /q "!OPEN_FLAG!" >nul 2>nul & start http://!OPEN_HOST!:!PORT! & exit)))"

if exist "node_modules\.bin\tsx.cmd" (
    call "node_modules\.bin\tsx.cmd" server\index.ts
) else (
    node "node_modules\tsx\dist\cli.mjs" server\index.ts
)
set "SERVER_RC=!ERRORLEVEL!"
del /f /q "!OPEN_FLAG!" >nul 2>nul
if !SERVER_RC! EQU 42 exit /b 0

pause
