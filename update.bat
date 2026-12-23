@echo off
setlocal EnableDelayedExpansion
title Foundry - Updater

:: ==========================================================================
:: Foundry Local PC Updater (mtb-coding/foundry-ai)
:: - Pulls the latest GitHub release efficiently (git fast-path or ZIP mirror)
:: - Preserves user data (.foundry\, .env*, local workspaces, logs)
:: - Skips npm install when package.json / lockfile did not change
:: - Safe self-update via %TEMP% copy so update.bat can update itself cleanly
:: ==========================================================================

set "REPO=mtb-coding/foundry-ai"
set "IS_RUNNER=0"
set "TARGET_DIR=%~dp0"
set "WAIT_PID="
set "AUTO_RESTART=0"
set "FORCE_UPDATE=0"

:parse_args
if "%~1"=="" goto args_done
if /i "%~1"=="--runner" (
    set "IS_RUNNER=1"
    shift
    goto parse_args
)
if /i "%~1"=="--dir" (
    set "TARGET_DIR=%~2"
    shift
    shift
    goto parse_args
)
if /i "%~1"=="--wait-pid" (
    set "WAIT_PID=%~2"
    shift
    shift
    goto parse_args
)
if /i "%~1"=="--restart" (
    set "AUTO_RESTART=1"
    shift
    goto parse_args
)
if /i "%~1"=="--force" (
    set "FORCE_UPDATE=1"
    shift
    goto parse_args
)
shift
goto parse_args

:args_done
:: Strip trailing backslash from TARGET_DIR (unless drive root like C:\)
if "%TARGET_DIR:~-1%"=="\" if not "%TARGET_DIR:~1%"==":\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

:: Relocate to %TEMP% on first invocation so overwriting update.bat never corrupts execution
if "!IS_RUNNER!"=="0" (
    set "RUNNER_SCRIPT=%TEMP%\foundry-updater-runner-%RANDOM%.bat"
    copy /y "%~f0" "!RUNNER_SCRIPT!" >nul 2>nul
    if !ERRORLEVEL! EQU 0 (
        set "FORWARD_FLAGS=--runner --dir "!TARGET_DIR!""
        if not "!WAIT_PID!"=="" set "FORWARD_FLAGS=!FORWARD_FLAGS! --wait-pid !WAIT_PID!"
        if "!AUTO_RESTART!"=="1" set "FORWARD_FLAGS=!FORWARD_FLAGS! --restart"
        if "!FORCE_UPDATE!"=="1" set "FORWARD_FLAGS=!FORWARD_FLAGS! --force"
        call "!RUNNER_SCRIPT!" !FORWARD_FLAGS!
        set "RUNNER_RC=!ERRORLEVEL!"
        del /f /q "!RUNNER_SCRIPT!" >nul 2>nul
        exit /b !RUNNER_RC!
    )
)

cd /d "!TARGET_DIR!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Could not access Foundry directory: !TARGET_DIR!
    pause
    exit /b 1
)

echo ==================================================
echo   Foundry Updater (%REPO%)
echo ==================================================
echo.
echo Install folder: !TARGET_DIR!
echo.

:: Verify required tools (Node.js + npm + curl)
where node >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Node.js is required to update Foundry.
    echo Install Node.js LTS from https://nodejs.org/ and try again.
    pause
    exit /b 1
)

where npm >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] npm is required to update Foundry.
    pause
    exit /b 1
)

where curl >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] curl.exe is required ^(built into Windows 10/11^).
    pause
    exit /b 1
)

:: Wait for the running Foundry server to shut down cleanly (when launched from the UI)
if not "!WAIT_PID!"=="" (
    echo [0/5] Waiting for running Foundry server ^(PID !WAIT_PID!^) to exit...
    set "PID_EXITED=0"
    for /l %%i in (1,1,20) do (
        if !PID_EXITED! EQU 0 (
            tasklist /FI "PID eq !WAIT_PID!" /NH 2>nul | findstr /R /C:" !WAIT_PID! " >nul
            if !ERRORLEVEL! NEQ 0 (
                set "PID_EXITED=1"
            ) else (
                ping -n 2 127.0.0.1 >nul
            )
        )
    )
    if !PID_EXITED! EQU 0 (
        echo [WARN] Foundry server ^(PID !WAIT_PID!^) is still running; attempting graceful stop...
        taskkill /PID !WAIT_PID! /T >nul 2>nul
        ping -n 3 127.0.0.1 >nul
    )
    echo.
)

:: Step 1: Check current version & fetch latest GitHub release metadata
echo [1/5] Checking latest release on github.com/%REPO% ...

set "WORK_TMP=%TEMP%\foundry-update-%RANDOM%-%RANDOM%"
mkdir "!WORK_TMP!" >nul 2>nul
set "RELEASE_JSON=!WORK_TMP!\release.json"
set "META_ENV=!WORK_TMP!\meta.cmd"

curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: Foundry-Updater" "https://api.github.com/repos/%REPO%/releases/latest" -o "!RELEASE_JSON!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Could not fetch latest release info from github.com/%REPO%.
    echo Check your internet connection or GitHub API rate limit and try again.
    goto cleanup_fail
)

:: Parse release JSON, compare SemVer, and snapshot dependency fingerprint via Node.js
node -e "const fs=require('fs'),crypto=require('crypto');const rel=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const pkg=fs.existsSync('package.json')?JSON.parse(fs.readFileSync('package.json','utf8')):{};const cur=String(pkg.version||'0.0.0').trim().replace(/^v/i,'').replace(/[^0-9A-Za-z._+-]/g,'')||'0.0.0';const tag=String(rel.tag_name||'').trim();if(!/^[0-9A-Za-z._-]+$/.test(tag)){console.error('Invalid release tag');process.exit(2);}const lat=tag.replace(/^v/i,'');const parse=s=>{const m=s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);return m?[+m[1],+(m[2]||0),+(m[3]||0),m[4]||'']:null;};const cmp=(a,b)=>{const pa=parse(a),pb=parse(b);if(!pa||!pb)return a===b?0:1;for(let i=0;i<3;i++)if(pa[i]!==pb[i])return pa[i]>pb[i]?1:-1;if(!pa[3]&&!pb[3])return 0;if(!pa[3])return 1;if(!pb[3])return -1;return pa[3]===pb[3]?0:(pa[3]>pb[3]?1:-1);};const newer=cmp(lat,cur)>0?'1':'0';const h=crypto.createHash('sha256');for(const f of ['package.json','package-lock.json','bun.lock']){if(fs.existsSync(f)){h.update(f);h.update(fs.readFileSync(f));}}const depHash=h.digest('hex');const out=['set \"CURRENT_VER='+cur+'\"','set \"LATEST_TAG='+tag+'\"','set \"LATEST_VER='+lat+'\"','set \"IS_NEWER='+newer+'\"','set \"DEP_HASH_BEFORE='+depHash+'\"'].join('\r\n')+'\r\n';fs.writeFileSync(process.argv[2],out,'utf8');" "!RELEASE_JSON!" "!META_ENV!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Failed to parse GitHub release metadata.
    goto cleanup_fail
)
call "!META_ENV!"

echo Current version: v!CURRENT_VER!
echo Latest release:  !LATEST_TAG!
echo.

if "!IS_NEWER!"=="0" if "!FORCE_UPDATE!"=="0" (
    echo Foundry is already up to date ^(v!CURRENT_VER!^).
    echo Pass --force to reinstall !LATEST_TAG!.
    echo.
    goto cleanup_done
)

:: Step 2: Update repository files efficiently (Git delta fast-path or ZIP mirror)
set "USE_GIT=0"
if exist ".git" (
    where git >nul 2>nul
    if !ERRORLEVEL! EQU 0 set "USE_GIT=1"
)

if "!USE_GIT!"=="1" goto update_via_git
goto update_via_zip

:update_via_git
echo [2/5] Updating via Git ^(fast delta fetch for !LATEST_TAG!^)...

:: Ensure origin points to mtb-coding/foundry-ai before fetching
set "ORIGIN_URL="
for /f "tokens=*" %%u in ('git remote get-url origin 2^>nul') do set "ORIGIN_URL=%%u"
echo !ORIGIN_URL! | findstr /i "mtb-coding/foundry-ai" >nul
if !ERRORLEVEL! NEQ 0 (
    echo [WARN] Git origin does not point to %REPO%; switching to release ZIP update.
    goto update_via_zip
)

:: Safely stash any uncommitted local changes so nothing is lost
set "STASHED=0"
for /f "tokens=*" %%s in ('git status --porcelain 2^>nul') do set "STASHED=1"
if "!STASHED!"=="1" (
    echo Saving local changes to git stash before updating...
    git stash push -u -m "foundry-auto-update-before-!LATEST_TAG!" >nul
    if !ERRORLEVEL! NEQ 0 (
        echo [WARN] Could not stash local changes; falling back to release ZIP update.
        goto update_via_zip
    )
)

git fetch --no-tags origin "refs/tags/!LATEST_TAG!:refs/tags/!LATEST_TAG!" 2>nul
if !ERRORLEVEL! NEQ 0 (
    git fetch --tags origin
    if !ERRORLEVEL! NEQ 0 (
        echo [WARN] Git fetch failed; falling back to release ZIP update.
        goto update_via_zip
    )
)

:: Try fast-forwarding current branch if possible, otherwise check out the release tag cleanly
git merge --ff-only "refs/tags/!LATEST_TAG!" >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    git checkout --force "refs/tags/!LATEST_TAG!"
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] Failed to check out !LATEST_TAG!.
        goto cleanup_fail
    )
)

if "!STASHED!"=="1" (
    echo Note: Your previous uncommitted changes were safely stored in "git stash list".
)
echo.
goto after_file_sync

:update_via_zip
echo [2/5] Downloading !LATEST_TAG! release archive from github.com/%REPO% ...

set "ZIP_FILE=!WORK_TMP!\foundry-!LATEST_TAG!.zip"
set "EXTRACT_DIR=!WORK_TMP!\extracted"
mkdir "!EXTRACT_DIR!" >nul 2>nul

curl -fsSL "https://github.com/%REPO%/archive/refs/tags/!LATEST_TAG!.zip" -o "!ZIP_FILE!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Failed to download release archive for !LATEST_TAG!.
    goto cleanup_fail
)

echo Extracting archive...
tar -xf "!ZIP_FILE!" -C "!EXTRACT_DIR!" 2>nul
if !ERRORLEVEL! NEQ 0 (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:ZIP_FILE -DestinationPath $env:EXTRACT_DIR -Force"
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] Failed to extract release archive.
        goto cleanup_fail
    )
)

set "SRC_ROOT="
for /d %%d in ("!EXTRACT_DIR!\*") do (
    if exist "%%~fd\package.json" set "SRC_ROOT=%%~fd"
)
if "!SRC_ROOT!"=="" (
    echo [ERROR] Extracted release archive is missing package.json.
    goto cleanup_fail
)

echo Syncing updated files ^(preserving .env, .foundry data, and node_modules^)...
robocopy "!SRC_ROOT!" "!TARGET_DIR!" /E /R:2 /W:1 /NP /NFL /NDL /NJH /NJS /XD .git node_modules dist .foundry .aistudio screenshots /XF .env .env.local .env.*.local *.db *.db-wal *.db-shm *.log >nul
set "ROBO_RC=!ERRORLEVEL!"
:: Robocopy exit codes 0-7 indicate success (8+ indicates copy errors)
if !ROBO_RC! GEQ 8 (
    echo [ERROR] File sync encountered errors ^(robocopy code !ROBO_RC!^).
    goto cleanup_fail
)
echo.

:after_file_sync
:: Step 3: Only reinstall npm dependencies when package.json / lockfile changed or node_modules missing
set "DEP_HASH_AFTER="
for /f "tokens=*" %%h in ('node -e "const fs=require('fs'),crypto=require('crypto');const h=crypto.createHash('sha256');for(const f of ['package.json','package-lock.json','bun.lock']){if(fs.existsSync(f)){h.update(f);h.update(fs.readFileSync(f));}}console.log(h.digest('hex'));"') do set "DEP_HASH_AFTER=%%h"

if not exist "node_modules\.bin\tsx.cmd" (
    echo [3/5] Installing npm dependencies ^(node_modules incomplete^)...
    call npm install --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        goto cleanup_fail
    )
) else if not "!DEP_HASH_BEFORE!"=="!DEP_HASH_AFTER!" (
    echo [3/5] Dependencies changed; updating node_modules...
    call npm install --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        goto cleanup_fail
    )
) else (
    echo [3/5] Dependencies unchanged; skipping npm install for a faster update.
)
echo.

:: Step 4: Rebuild production frontend bundle into dist\
echo [4/5] Building Foundry frontend bundle...
call npm run build
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] npm run build failed.
    goto cleanup_fail
)
echo.

:: Step 5: Finish and restart Foundry if requested
echo [5/5] Update complete! Foundry is now on !LATEST_TAG!.
echo.

:cleanup_done
if exist "!WORK_TMP!" rmdir /s /q "!WORK_TMP!" >nul 2>nul

if "!AUTO_RESTART!"=="1" (
    echo Starting Foundry...
    start "Foundry - Local Studio" /d "!TARGET_DIR!" cmd /c "start.bat"
    ping -n 3 127.0.0.1 >nul
    exit /b 0
)

echo Press any key to close, or run start.bat to launch Foundry.
pause
exit /b 0

:cleanup_fail
if exist "!WORK_TMP!" rmdir /s /q "!WORK_TMP!" >nul 2>nul
echo.
echo Update did not complete. Your local data ^(.foundry\ and .env^) was not modified.
pause
exit /b 1
