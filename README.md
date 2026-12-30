# Foundry — Local Ollama Studio

Foundry is a local-first AI coding studio and model harness built for **Ollama**. It combines streaming local model inference, autonomous workspace tools, surgical search-and-replace patching, live multi-file React/HTML/SVG/Mermaid rendering, syntax-highlighted editing, and direct local disk folder synchronization.

---

## Prerequisites

- **[Ollama](https://ollama.com/)** installed and running locally (`ollama serve`)
- **Node.js (LTS)** (runs the `server/index.ts` backend and builds the frontend)

Recommended local models:
```bash
ollama pull qwen2.5-coder:7b
# or larger / reasoning models:
ollama pull qwen2.5-coder:32b
ollama pull deepseek-r1:14b
# optional embedding model for semantic search & RAG:
ollama pull nomic-embed-text
```

---

## Quick Start

### Windows (Recommended — 1-Click Launcher)

1. Make sure Ollama is running (`ollama serve`).
2. Double-click **`start.bat`** inside the project folder.

On first launch, `start.bat` automatically runs `npm install --legacy-peer-deps`, builds the production frontend into `dist\`, starts the Node.js backend (`server/index.ts`) in production mode on `http://127.0.0.1:3000`, and opens your browser. Subsequent launches skip the build and start immediately.

> **Rebuilding after pulling updates:** Delete the `dist\` folder (or run `npm run build` in Command Prompt) before running `start.bat` again.

### Manual Setup (Command Prompt / macOS / Linux)

Use **Command Prompt (`cmd`)**, Git Bash, or a Unix terminal:

```bash
npm install --legacy-peer-deps
npm run build
NODE_ENV=production npm start
```
On Windows Command Prompt, run `set NODE_ENV=production && npm start` for the last line.

Then open **http://127.0.0.1:3000**.

> **Windows PowerShell Note:**
> - Older Windows PowerShell 5.1 does not support `&&` between commands—run each line separately or use `;`.
> - If PowerShell blocks `npm` with `npm.ps1 cannot be loaded`, either run commands in **Command Prompt (`cmd`)**, use `npm.cmd`, or run:
>   ```powershell
>   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
>   ```

### Alternative: Node.js Dev Server

If you want Vite's dev server with hot reloading:

```bash
npm install --legacy-peer-deps
npm run dev
```

---

## Usage Guide

### 1. Connecting to Ollama & Managing VRAM

- When Foundry detects `http://127.0.0.1:11434`, it automatically switches from **Demo Mode** to **Local Ollama** and populates your installed models in the composer dropdown.
- Click **Engine Settings** (top right) to:
  - Change the Ollama endpoint URL or switch between **Server Proxy (`/api/ollama`)** and **Direct Browser Fetch** (direct fetch requires `OLLAMA_ORIGINS="*" ollama serve`).
  - **Pull** new models from the Ollama library with live progress.
  - **Monitor VRAM (`/api/ps`)** and **Unload** models from GPU memory or delete unused local models.
  - Tune `Temperature`, `Top P`, `num_ctx`, `Max Output Tokens`, auto context compaction, persistent memory, and inspect or customize **System Instructions** directly.

> **Note:** Demo Mode provides deterministic offline previews for testing the UI without Ollama running.

---

### 2. Autonomous Agent Mode

Toggle **Agent** in the prompt composer (enabled by default) to let your model inspect and modify your workspace iteratively instead of guessing blindly:

- **`list_files`**: Browse files in the workspace.
- **`read_file`**: Read line-numbered source slices.
- **`search_code`**: Search across workspace files for symbols or patterns.
- **`semantic_search`**: Search indexed workspace files by natural language meaning using your selected Ollama embedding model.
- **`write_file`**: Create new files cleanly.
- **`patch_file`**: Apply targeted search-and-replace edits.
- **`run_command`**: Execute shell commands (tests, Python scripts, linters) inside your linked folder or sandbox.
- **`delete_file`**: Delete a single file inside the workspace. Directories, path traversal, and files outside the workspace are rejected.
- **`memory_read` / `memory_write` / `memory_delete`**: Read, save, and manage persistent cross-session facts and project conventions.

An **Agent Tool Steps** timeline appears inside the assistant message showing arguments, execution duration, and stdout/stderr. When **Require approval before executing shell commands** or **Require approval before deleting workspace files** is enabled in Engine Settings, those actions pause with confirm and reject buttons before running.

---

### 3. Surgical Search-and-Replace Patching

Instead of rewriting entire 500-line files, models can emit `<foundry_patch path="...">` blocks containing `SEARCH` / `REPLACE` hunks.

- Foundry applies patches with exact matching first and falls back to indentation-tolerant line matching for smaller local models.
- Each patch renders an inline red/green diff card with **Inspect**, **Revert**, and **Apply Patch / Retry Patch** controls.
- Enable **Require approval before applying `<foundry_patch>` diffs** in **Engine Settings** if you prefer manual review before patches touch files.

---

### 4. Multi-File Artifact Studio & Live Previews

Generated `<artifact>` blocks open in the right-hand **Artifact Studio**:

- **Multi-File React TSX**: React artifacts can import modules directly from your workspace files (e.g., `import { ... } from './types/kanban'` or `@/...`, `.ts`, `.tsx`, `.js`, `.jsx`, `.css`, and `.json`).
- **Live Mermaid Diagrams**: `mermaid` artifacts automatically render to crisp dark/light SVGs with 1-click SVG download.
- **HTML, SVG & Markdown**: Live sandboxed previews with Desktop / Tablet / Mobile viewport toggles.
- **Version History & Diffs**: Every iteration on an artifact ID creates a selectable `v1`, `v2`, `v3` snapshot with a **Diff** tab.
- **1-Click Error Repair**: Runtime or compile errors in preview are captured in the bottom console bar with a **Fix with Model** button that sends the stack trace back to chat.

---

### 5. Workspace Files, CodeMirror 6 & Local Disk Sync

Open the **Files** tab in the Studio pane to manage project files:

- **CodeMirror 6 Editor**: Syntax-highlighted editing for TypeScript, TSX, JavaScript, Python, HTML, CSS, JSON, and Markdown, plus a **Diff** view comparing against previous versions.
- **Link Local Folder**: Click **Link Folder** and enter an absolute path (e.g., `D:\Projects\my-app` or `/home/user/project`) to load files from disk. Edits, model writes, surgical patches, and file deletes sync back to that directory (with strict path-containment safety).
- **Semantic Search & Embeddings (RAG)**: Open **Semantic** inside **Files** (or **Engine Settings**) to choose any installed Ollama embedding model (`nomic-embed-text`, `mxbai-embed-large`, `bge-m3`, etc.), index workspace files incrementally, search your codebase by natural language meaning, and auto-inject top matching code chunks into prompts as well as expose `semantic_search` to the running coding model.
- **Import & Export**: Drag-and-drop files/folders onto the composer, upload individual files, or export the workspace as `foundry-workspace.zip`.

---

### 6. Context Compaction, Persistent Memory & Shortcuts

- **Auto Context Compaction**: When conversation history approaches `num_ctx` (configurable at 60%, 72%, or 85%), Foundry automatically summarizes older turns into a compact technical state block while keeping recent turns verbatim. You can also trigger **Compact Context** manually above the composer or inspect/reset the summary banner at the top of chat.
- **Cross-Session Model Memory**: Click **Memory** in the left sidebar to save `global` (all sessions) or `session`-scoped conventions. Active memories are automatically injected into the system prompt and accessible to the coding model via `memory_read`, `memory_write`, and `memory_delete`.
- **`@` File Mentions**: Type `@` in the prompt box to fuzzy-search and attach workspace files directly to your turn.
- **Multimodal Vision**: Drop, paste, or upload images when using vision-capable Ollama models (e.g., `gemma3`, `llava`, `qwen2.5vl`).
- **Edit & Branch Conversations**: Hover any user prompt and click **Edit** (save & regenerate from that turn) or **Branch** (clone history and workspace files into a new session).
- **Command Palette (`Ctrl+K` / `Cmd+K`)**: Quickly switch models, open files/artifacts/memory, compact context, toggle Agent Mode, switch themes, or open Engine Settings.
- **`Enter` / `Shift+Enter`**: Send prompt / insert newline.

---

## Using Foundry from Another Device

Foundry accepts connections only from this computer by default. To allow other devices on your network, set `HOST=0.0.0.0` before you start `server/index.ts`, then open the link it prints:

```
http://192.168.1.5:3000/?key=...
```

- **Anyone with the access key can run commands on this computer.** Share it only with people you trust.
- The connection is not encrypted, so use it only on networks you trust. For anything else, put an HTTPS reverse proxy in front, set `FOUNDRY_ACCESS_KEY`, and list the proxy's host name in `FOUNDRY_ALLOWED_HOSTS`. The proxy must pass on the original `Host` header and set `X-Forwarded-For` and `X-Forwarded-Proto`; without them, Foundry can mistake its requests for local ones.
- The key changes at every start. Set `FOUNDRY_ACCESS_KEY` (at least 16 characters) to keep the same one.
- This computer doesn't need the key when you open `http://localhost:3000`.
- Browsers allow the microphone only on HTTPS or localhost, so voice input doesn't work over plain HTTP.
- In development mode, artifact previews don't load on other devices. Use the production build.

---

## Running Tests

Run the full TypeScript test suite (server and frontend):
```bash
npm test
```

Or run targeted test files (parser, tree/diff utils, surgical patching, agent tool runner, renderables, embeddings, context compaction, persistent memory, security, workspace paths):
```bash
npx --yes tsx --test src/utils/harnessParser.test.ts src/utils/workspaceTree.test.ts src/utils/surgicalPatch.test.ts src/utils/agentRunner.test.ts src/utils/renderableTypes.test.ts src/utils/embeddings.test.ts src/utils/contextCompaction.test.ts src/utils/memoryStore.test.ts server/lib/localSecurity.test.ts server/lib/workspacePaths.test.ts
```

Archived legacy Python backend tests (kept in `archive/legacy-python-backend/` for reference):
```bash
PYTHONPATH=archive/legacy-python-backend python3 -m unittest -v backend_test
```

---

## Troubleshooting

- **Ollama shows "Unreachable"**: Ensure `ollama serve` is running on `127.0.0.1:11434`. Use **Server Proxy (`/api/ollama`)** transport (default) so you don't hit browser CORS blocks.
- **`ERESOLVE` during `npm install`**: Included `.npmrc` sets `legacy-peer-deps=true`; if installing manually, pass `--legacy-peer-deps`.
- **Blank page on Windows**: Always open the app via `http://127.0.0.1:3000` served by `server/index.ts` (never double-click `dist\index.html` directly as a `file://` URL).
- **Local server bind**: `server/index.ts` listens on `127.0.0.1` by default. Workspace and model-management routes require a per-launch `X-Foundry-Token` header, which the server injects into the served page. To open Foundry from other devices, see [Using Foundry from Another Device](#using-foundry-from-another-device).
