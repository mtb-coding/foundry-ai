@echo off
setlocal DisableDelayedExpansion
title Foundry - Updater

:: ==========================================================================
:: Foundry Local PC Updater (mtb-coding/foundry-ai)
:: - Pulls the latest GitHub release efficiently (git fast-path or ZIP mirror)
:: - Preserves user data (.foundry\, .env*, local workspaces, untracked files)
:: - Removes stale files on ZIP updates via managed release manifest
:: - Skips npm install when package.json / lockfile did not change
:: - Safe self-update via %TEMP% copy so update.bat can update itself cleanly
:: ==========================================================================

set "REPO=mtb-coding/foundry-ai"
set "IS_RUNNER=0"
set "SELF_BAT=%~f0"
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

:: Enable delayed expansion AFTER capturing %~dp0 / %~f0 / %~2 so paths containing '!' are preserved verbatim
setlocal EnableDelayedExpansion

:: Relocate to %TEMP% on first invocation so overwriting update.bat never corrupts execution
if "!IS_RUNNER!"=="0" (
    set "RUNNER_SCRIPT=%TEMP%\foundry-updater-runner-%RANDOM%.bat"
    copy /y "!SELF_BAT!" "!RUNNER_SCRIPT!" >nul 2>nul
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
        ping -n 4 127.0.0.1 >nul
        tasklist /FI "PID eq !WAIT_PID!" /NH 2>nul | findstr /R /C:" !WAIT_PID! " >nul
        if !ERRORLEVEL! EQU 0 (
            echo [WARN] Server did not exit gracefully; force-stopping PID !WAIT_PID!...
            taskkill /PID !WAIT_PID! /T /F >nul 2>nul
            ping -n 3 127.0.0.1 >nul
        )
    )
    echo.
)

:: Step 1: Check current version & fetch latest GitHub release metadata
echo [1/5] Checking latest release on github.com/%REPO% ...

set "WORK_TMP=%TEMP%\foundry-update-%RANDOM%-%RANDOM%"
mkdir "!WORK_TMP!" >nul 2>nul
set "RELEASE_JSON=!WORK_TMP!\release.json"
set "META_ENV=!WORK_TMP!\meta.cmd"
set "MANIFEST_FILE=!TARGET_DIR!\.foundry\updater-manifest.json"
set "NODE_RUN_HELPER=const fs=require('fs'),s=fs.readFileSync(process.argv[1],'utf8'),m='rem //FOUNDRY_'+'JS_START',e='rem //FOUNDRY_'+'JS_END',a=s.indexOf(m),b=s.indexOf(e);if(a===-1)process.exit(3);if(b===-1)process.exit(3);new Function('require','process','args',s.slice(a+m.length,b))(require,process,process.argv.slice(2));"

curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: Foundry-Updater" "https://api.github.com/repos/%REPO%/releases/latest" -o "!RELEASE_JSON!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Could not fetch latest release info from github.com/%REPO%.
    echo Check your internet connection, confirm a non-prerelease exists, or wait if GitHub API rate-limited you.
    goto cleanup_fail
)

:: Parse release JSON, compare SemVer, and snapshot dependency fingerprint via embedded Node.js helper
node -e "!NODE_RUN_HELPER!" "!SELF_BAT!" meta "!RELEASE_JSON!" "!META_ENV!"
if !ERRORLEVEL! NEQ 0 (
    echo [ERROR] Failed to parse GitHub release metadata.
    goto cleanup_fail
)
if not exist "!META_ENV!" (
    echo [ERROR] Failed to parse GitHub release metadata.
    goto cleanup_fail
)
call "!META_ENV!"

echo Current version: v!CURRENT_VER!
echo Latest release:  !LATEST_TAG!
echo.

if "!IS_NEWER!"=="0" if "!FORCE_UPDATE!"=="0" (
    if not exist ".git" (
        node -e "!NODE_RUN_HELPER!" "!SELF_BAT!" prune-retired "!TARGET_DIR!"
    )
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
echo "!ORIGIN_URL!" | findstr /i "mtb-coding/foundry-ai" >nul
if !ERRORLEVEL! NEQ 0 (
    echo [WARN] Git origin does not point to %REPO%; switching to release ZIP update.
    goto update_via_zip
)

set "ORIG_BRANCH="
for /f "tokens=*" %%b in ('git rev-parse --abbrev-ref HEAD 2^>nul') do set "ORIG_BRANCH=%%b"

:: Safely stash tracked local modifications only (never sweep untracked user files into git stash)
set "STASHED=0"
for /f "tokens=*" %%s in ('git status --porcelain --untracked-files=no 2^>nul') do set "STASHED=1"
if "!STASHED!"=="1" (
    echo Saving tracked local changes to git stash before updating...
    git stash push -m "foundry-auto-update-before-!LATEST_TAG!" >nul
    if !ERRORLEVEL! NEQ 0 (
        echo [WARN] Could not stash tracked local changes; falling back to release ZIP update.
        goto update_via_zip
    )
)

git fetch --no-tags --force origin "refs/tags/!LATEST_TAG!:refs/tags/!LATEST_TAG!" 2>nul
if !ERRORLEVEL! NEQ 0 (
    git fetch --tags --force origin
    if !ERRORLEVEL! NEQ 0 (
        echo [WARN] Git fetch failed; falling back to release ZIP update.
        if "!STASHED!"=="1" (
            echo Restoring your stashed local changes...
            git stash pop >nul 2>nul
            if !ERRORLEVEL! NEQ 0 echo [WARN] Could not auto-restore stash; run "git stash pop" manually.
            set "STASHED=0"
        )
        goto update_via_zip
    )
)

:: Try fast-forwarding current branch if possible, otherwise check out the release tag cleanly
set "DETACHED_NOTICE=0"
git merge --ff-only "refs/tags/!LATEST_TAG!" >nul 2>nul
if !ERRORLEVEL! NEQ 0 (
    git checkout --force "refs/tags/!LATEST_TAG!"
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] Failed to check out !LATEST_TAG!.
        if "!STASHED!"=="1" (
            echo Restoring your stashed local changes...
            git stash pop >nul 2>nul
            if !ERRORLEVEL! NEQ 0 echo [WARN] Could not auto-restore stash; run "git stash pop" manually.
        )
        goto cleanup_fail
    )
    set "DETACHED_NOTICE=1"
)

if "!DETACHED_NOTICE!"=="1" (
    if not "!ORIG_BRANCH!"=="" if not "!ORIG_BRANCH!"=="HEAD" (
        echo Note: Checked out release tag !LATEST_TAG! ^(detached HEAD^). Return anytime with: git checkout !ORIG_BRANCH!
    ) else (
        echo Note: Checked out release tag !LATEST_TAG! ^(detached HEAD^).
    )
)
if "!STASHED!"=="1" (
    echo Note: Your previous tracked local edits were safely saved in "git stash list".
)
:: Keep updater manifest synced with tracked repo files in case a future update falls back to ZIP
set "GIT_FILES_LIST=!WORK_TMP!\git-files.txt"
git ls-files -z > "!GIT_FILES_LIST!" 2>nul
if !ERRORLEVEL! EQU 0 (
    set "GIT_HELPER_BAT=!SELF_BAT!"
    if exist "!TARGET_DIR!\update.bat" set "GIT_HELPER_BAT=!TARGET_DIR!\update.bat"
    node -e "!NODE_RUN_HELPER!" "!GIT_HELPER_BAT!" write-git-manifest "!GIT_FILES_LIST!" "!MANIFEST_FILE!" 2>nul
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

set "PREV_TREE_JSON=!WORK_TMP!\prev-tree.json"
if not exist "!MANIFEST_FILE!" (
    if not "!CURRENT_VER!"=="" if not "!CURRENT_VER!"=="0.0.0" if not "!CURRENT_VER!"=="!LATEST_VER!" (
        curl -fsSL --max-time 10 -H "Accept: application/vnd.github+json" -H "User-Agent: Foundry-Updater" "https://api.github.com/repos/%REPO%/git/trees/v!CURRENT_VER!?recursive=1" -o "!PREV_TREE_JSON!" 2>nul
        if !ERRORLEVEL! NEQ 0 del /f /q "!PREV_TREE_JSON!" >nul 2>nul
    )
)

echo Syncing updated files ^(preserving .env, .foundry data, and node_modules^)...
robocopy "!SRC_ROOT!" "!TARGET_DIR!" /E /R:2 /W:1 /NP /NFL /NDL /NJH /NJS /XD .git node_modules dist .foundry .aistudio screenshots /XF .env .env.local .env.*.local *.db *.db-wal *.db-shm *.log >nul
set "ROBO_RC=!ERRORLEVEL!"
:: Robocopy exit codes 0-7 indicate success (8+ indicates copy errors)
if !ROBO_RC! GEQ 8 (
    echo [ERROR] File sync encountered errors ^(robocopy code !ROBO_RC!^).
    goto cleanup_fail
)

:: Remove files shipped in the previous release (or known relocated files) that were deleted/moved upstream.
:: Prefer the newly downloaded update.bat helper so incoming cleanup rules take effect immediately.
set "SYNC_HELPER_BAT=!SELF_BAT!"
if exist "!SRC_ROOT!\update.bat" set "SYNC_HELPER_BAT=!SRC_ROOT!\update.bat"
node -e "!NODE_RUN_HELPER!" "!SYNC_HELPER_BAT!" sync-manifest "!SRC_ROOT!" "!TARGET_DIR!" "!MANIFEST_FILE!" "!PREV_TREE_JSON!"
if !ERRORLEVEL! NEQ 0 if not "!SYNC_HELPER_BAT!"=="!SELF_BAT!" (
    node -e "!NODE_RUN_HELPER!" "!SELF_BAT!" sync-manifest "!SRC_ROOT!" "!TARGET_DIR!" "!MANIFEST_FILE!" "!PREV_TREE_JSON!"
)
if !ERRORLEVEL! NEQ 0 (
    echo [WARN] Could not prune stale files from previous release manifest ^(update files were still synced^).
)
echo.

:after_file_sync
:: Step 3: Only reinstall npm dependencies when package.json / lockfile changed or node_modules missing
set "DEP_HASH_FILE=!WORK_TMP!\dep-hash.txt"
set "DEP_HASH_AFTER="
node -e "!NODE_RUN_HELPER!" "!SELF_BAT!" hash "!DEP_HASH_FILE!"
if !ERRORLEVEL! EQU 0 if exist "!DEP_HASH_FILE!" (
    set /p DEP_HASH_AFTER=<"!DEP_HASH_FILE!"
)

set "NEEDS_INSTALL=0"
if not exist "node_modules\.bin\tsx.cmd" if not exist "node_modules\tsx\dist\cli.mjs" set "NEEDS_INSTALL=1"
if not exist "node_modules\.bin\vite.cmd" if not exist "node_modules\vite\bin\vite.js" set "NEEDS_INSTALL=1"

if "!NEEDS_INSTALL!"=="1" (
    echo [3/5] Installing npm dependencies ^(node_modules incomplete^)...
    call npm install --include=dev --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        goto cleanup_fail
    )
) else if not "!DEP_HASH_BEFORE!"=="!DEP_HASH_AFTER!" (
    echo [3/5] Dependencies changed; updating node_modules...
    call npm install --include=dev --legacy-peer-deps
    if !ERRORLEVEL! NEQ 0 (
        echo [ERROR] npm install failed.
        goto cleanup_fail
    )
) else (
    echo [3/5] Dependencies unchanged; skipping npm install for a faster update.
)
if not exist "node_modules\.bin\tsx.cmd" if not exist "node_modules\tsx\dist\cli.mjs" (
    echo [ERROR] tsx is still missing after npm install.
    echo Run manually: npm install --include=dev --legacy-peer-deps
    goto cleanup_fail
)
if not exist "node_modules\.bin\vite.cmd" if not exist "node_modules\vite\bin\vite.js" (
    echo [ERROR] vite is still missing after npm install.
    echo Run manually: npm install --include=dev --legacy-peer-deps
    goto cleanup_fail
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

:: ==========================================================================
:: Embedded Node.js helper (never executed by cmd.exe; read by Node from !SELF_BAT!)
:: Avoids all cmd.exe / EnableDelayedExpansion escaping bugs (^, !, &, |, <, >)
:: ==========================================================================
rem //FOUNDRY_JS_START
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');

const EXCLUDED_DIRS = new Set(['.git', 'node_modules', 'dist', '.foundry', '.aistudio', 'screenshots']);

const RETIRED_RELOCATIONS = [
  ['server.ts', 'server/index.ts'],
  ['browserInspector.ts', 'server/lib/browserInspector.ts'],
  ['browserInspector.test.ts', 'server/lib/browserInspector.test.ts'],
  ['cloudProviders.ts', 'server/lib/cloudProviders.ts'],
  ['cloudProviders.test.ts', 'server/lib/cloudProviders.test.ts'],
  ['codeIntel.ts', 'server/lib/codeIntel.ts'],
  ['codeIntel.test.ts', 'server/lib/codeIntel.test.ts'],
  ['commandSandbox.ts', 'server/lib/commandSandbox.ts'],
  ['commandSandbox.test.ts', 'server/lib/commandSandbox.test.ts'],
  ['documentExtractor.ts', 'server/lib/documentExtractor.ts'],
  ['documentExtractor.test.ts', 'server/lib/documentExtractor.test.ts'],
  ['gitManager.ts', 'server/lib/gitManager.ts'],
  ['gitManager.test.ts', 'server/lib/gitManager.test.ts'],
  ['latexCompiler.ts', 'server/lib/latexCompiler.ts'],
  ['latexCompiler.test.ts', 'server/lib/latexCompiler.test.ts'],
  ['localSecurity.ts', 'server/lib/localSecurity.ts'],
  ['localSecurity.test.ts', 'server/lib/localSecurity.test.ts'],
  ['mcpBridge.ts', 'server/lib/mcpBridge.ts'],
  ['networkAccess.ts', 'server/lib/networkAccess.ts'],
  ['networkAccess.test.ts', 'server/lib/networkAccess.test.ts'],
  ['pythonRunner.ts', 'server/lib/pythonRunner.ts'],
  ['pythonRunner.test.ts', 'server/lib/pythonRunner.test.ts'],
  ['sqliteStore.ts', 'server/lib/sqliteStore.ts'],
  ['sqliteStore.test.ts', 'server/lib/sqliteStore.test.ts'],
  ['terminalManager.ts', 'server/lib/terminalManager.ts'],
  ['terminalManager.test.ts', 'server/lib/terminalManager.test.ts'],
  ['webTools.ts', 'server/lib/webTools.ts'],
  ['webTools.test.ts', 'server/lib/webTools.test.ts'],
  ['windowsCommand.ts', 'server/lib/windowsCommand.ts'],
  ['windowsCommand.test.ts', 'server/lib/windowsCommand.test.ts'],
  ['workspacePaths.ts', 'server/lib/workspacePaths.ts'],
  ['workspacePaths.test.ts', 'server/lib/workspacePaths.test.ts'],
  ['workspaceScan.ts', 'server/lib/workspaceScan.ts'],
  ['workspaceScan.test.ts', 'server/lib/workspaceScan.test.ts'],
  ['serverImageGenRoutes.ts', 'server/routes/imageGen.ts'],
  ['serverLlamaCppRoutes.ts', 'server/routes/llamaCpp.ts'],
  ['serverReleasesRoute.ts', 'server/routes/releases.ts'],
  ['serverReleasesRoute.test.ts', 'server/routes/releases.test.ts'],
  ['serverVoiceRoutes.ts', 'server/routes/voice.ts'],
  ['serverVoiceRoutes.test.ts', 'server/routes/voice.test.ts'],
  ['backend.py', 'archive/legacy-python-backend/backend.py'],
  ['backend_test.py', 'archive/legacy-python-backend/backend_test.py'],
];

function normalizeRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function isProtectedRelativePath(relPosix) {
  const norm = normalizeRel(relPosix);
  if (!norm || norm.includes('\0') || norm.split('/').includes('..')) return true;
  const parts = norm.split('/');
  if (EXCLUDED_DIRS.has(parts[0])) return true;
  const base = parts[parts.length - 1];
  if (/^\.env(?:\.|$)/i.test(base) && base.toLowerCase() !== '.env.example') return true;
  if (/\.(?:db|db-wal|db-shm|log)$/i.test(base)) return true;
  return false;
}

function listManagedFiles(rootDir) {
  const out = [];
  const walk = (absDir, relPrefix) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPosix = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      if (isProtectedRelativePath(relPosix)) continue;
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, relPosix);
      } else if (entry.isFile()) {
        out.push(relPosix);
      }
    }
  };
  walk(rootDir, '');
  out.sort();
  return out;
}

function computeDepHash() {
  const h = nodeCrypto.createHash('sha256');
  for (const f of ['package.json', 'package-lock.json', 'bun.lock']) {
    if (fs.existsSync(f)) {
      h.update(f);
      h.update(fs.readFileSync(f));
    }
  }
  return h.digest('hex');
}

function parseSemver(s) {
  const m = String(s || '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0), m[4] || ''] : null;
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a === b ? 0 : 1;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  if (!pa[3] && !pb[3]) return 0;
  if (!pa[3]) return 1;
  if (!pb[3]) return -1;
  return pa[3] === pb[3] ? 0 : pa[3] > pb[3] ? 1 : -1;
}

function pruneEmptyParents(filePath, resolvedRoot) {
  let dir = path.dirname(filePath);
  while (dir.startsWith(resolvedRoot + path.sep) && dir !== resolvedRoot) {
    try {
      if (fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        dir = path.dirname(dir);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

function safeUnlinkRel(rel, resolvedTarget) {
  if (isProtectedRelativePath(rel)) return false;
  const abs = path.resolve(resolvedTarget, rel);
  if (!abs.startsWith(resolvedTarget + path.sep)) return false;
  try {
    if (fs.existsSync(abs) && fs.lstatSync(abs).isFile()) {
      fs.unlinkSync(abs);
      pruneEmptyParents(abs, resolvedTarget);
      return true;
    }
  } catch {
    // Keep going if a stale file is locked or already removed
  }
  return false;
}

const mode = args[0];
if (mode === 'hash') {
  const outPath = args[1];
  if (!outPath) process.exit(2);
  fs.writeFileSync(outPath, computeDepHash(), 'utf8');
} else if (mode === 'meta') {
  const relPath = args[1];
  const metaOutPath = args[2];
  if (!relPath || !metaOutPath) process.exit(2);
  const rel = JSON.parse(fs.readFileSync(relPath, 'utf8'));
  const pkg = fs.existsSync('package.json')
    ? JSON.parse(fs.readFileSync('package.json', 'utf8'))
    : {};
  const cur =
    String(pkg.version || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .replace(/[^0-9A-Za-z._+-]/g, '') || '0.0.0';
  const tag = String(rel.tag_name || '').trim();
  if (!/^[0-9A-Za-z._-]+$/.test(tag)) {
    console.error('Invalid release tag');
    process.exit(2);
  }
  const lat = tag.replace(/^v/i, '');
  const newer = compareSemver(lat, cur) > 0 ? '1' : '0';
  const depHash = computeDepHash();
  const out =
    [
      'set "CURRENT_VER=' + cur + '"',
      'set "LATEST_TAG=' + tag + '"',
      'set "LATEST_VER=' + lat + '"',
      'set "IS_NEWER=' + newer + '"',
      'set "DEP_HASH_BEFORE=' + depHash + '"',
    ].join('\r\n') + '\r\n';
  fs.writeFileSync(metaOutPath, out, 'utf8');
} else if (mode === 'sync-manifest') {
  const srcRoot = args[1];
  const targetDir = args[2];
  const manifestPath = args[3];
  const prevTreePath = args[4] && args[4] !== '--case-insensitive' ? args[4] : '';
  const caseInsensitive = process.platform === 'win32' || args.includes('--case-insensitive');
  if (!srcRoot || !targetDir || !manifestPath) process.exit(2);

  const resolvedTarget = path.resolve(targetDir);
  const nextFiles = listManagedFiles(srcRoot);
  const nextSet = new Set(nextFiles);
  const nextSetLower = new Set(nextFiles.map((f) => f.toLowerCase()));
  const inNext = (rel) => (caseInsensitive ? nextSetLower.has(rel.toLowerCase()) : nextSet.has(rel));

  const candidates = new Set();
  if (fs.existsSync(manifestPath)) {
    try {
      const prevRaw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const prevFiles = Array.isArray(prevRaw && prevRaw.files) ? prevRaw.files : [];
      for (const rel of prevFiles) {
        if (typeof rel === 'string') {
          const norm = normalizeRel(rel);
          if (norm) candidates.add(norm);
        }
      }
    } catch {
      // Ignore corrupt previous manifest and rewrite cleanly
    }
  } else if (prevTreePath && fs.existsSync(prevTreePath)) {
    try {
      const treeRaw = JSON.parse(fs.readFileSync(prevTreePath, 'utf8'));
      const treeEntries = Array.isArray(treeRaw && treeRaw.tree) ? treeRaw.tree : [];
      for (const entry of treeEntries) {
        if (entry && entry.type === 'blob' && typeof entry.path === 'string') {
          const norm = normalizeRel(entry.path);
          if (norm) candidates.add(norm);
        }
      }
    } catch {
      // Ignore unreadable GitHub tree snapshot
    }
  }

  for (const [oldRel, newRel] of RETIRED_RELOCATIONS) {
    if (inNext(newRel) || fs.existsSync(path.resolve(resolvedTarget, newRel))) {
      candidates.add(oldRel);
    }
  }

  let removedCount = 0;
  for (const rel of candidates) {
    if (!rel || inNext(rel) || isProtectedRelativePath(rel)) continue;
    if (safeUnlinkRel(rel, resolvedTarget)) {
      removedCount += 1;
    }
  }
  if (removedCount > 0) {
    console.log('Removed ' + removedCount + ' obsolete/moved file(s) from previous release.');
  }

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify({ files: nextFiles }, null, 2) + '\n', 'utf8');
} else if (mode === 'prune-retired') {
  const targetDir = args[1];
  if (!targetDir) process.exit(2);
  const resolvedTarget = path.resolve(targetDir);
  let removedCount = 0;
  for (const [oldRel, newRel] of RETIRED_RELOCATIONS) {
    if (oldRel.toLowerCase() === newRel.toLowerCase()) continue;
    const newAbs = path.resolve(resolvedTarget, newRel);
    if (!newAbs.startsWith(resolvedTarget + path.sep)) continue;
    try {
      if (!fs.existsSync(newAbs) || !fs.lstatSync(newAbs).isFile()) continue;
    } catch {
      continue;
    }
    if (safeUnlinkRel(oldRel, resolvedTarget)) {
      removedCount += 1;
    }
  }
  if (removedCount > 0) {
    console.log('Cleaned up ' + removedCount + ' obsolete/moved file(s) from previous layout.');
  }
} else if (mode === 'write-git-manifest') {
  const gitFilesListPath = args[1];
  const manifestPath = args[2];
  if (!gitFilesListPath || !manifestPath) process.exit(2);
  const raw = fs.readFileSync(gitFilesListPath, 'utf8');
  const fileSet = new Set();
  for (const entry of raw.split('\0')) {
    const norm = normalizeRel(entry);
    if (!norm || isProtectedRelativePath(norm)) continue;
    fileSet.add(norm);
  }
  const files = Array.from(fileSet).sort();
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify({ files }, null, 2) + '\n', 'utf8');
} else {
  process.exit(2);
}
rem //FOUNDRY_JS_END
