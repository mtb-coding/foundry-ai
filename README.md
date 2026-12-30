# Foundry — Local AI Studio

Foundry (`v1.28.0`) is a local-first AI studio and coding harness built for **Ollama**, managed **`llama.cpp`**, local OpenAI-compatible runtimes, and optional server-side cloud providers. It combines streaming model inference, autonomous workspace/Python/web/MCP tools, surgical search-and-replace patching, live multi-file React/HTML/SVG/Mermaid/LaTeX rendering with visual diffs, Voice Mode, Image Generation, customizable Studio Theme Presets, and SQLite-backed persistence.

---

## Prerequisites

- **Node.js (LTS)** (runs the `server/index.ts` backend and builds the Vite frontend)
- **At least one model runtime:**
  - **[Ollama](https://ollama.com/)** running locally (`ollama serve`)
  - **Managed `llama.cpp`** (`llama-server` configured and launched directly from **Engine Settings**)
  - **Local OpenAI-compatible server** (LM Studio, vLLM, MLX, etc.)
  - **Optional cloud providers** via server-side API keys in `.env` (see [`.env.example`](.env.example))
- **Optional tooling:**
  - **Python 3** for the sandboxed `run_python` tool and inline Python execution on code blocks
  - **LaTeX** (`pdflatex` / `xelatex` / `lualatex`) for compiling LaTeX documents to PDF

Recommended local Ollama models:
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

### Windows (Recommended — 1-Click Launcher & Updater)

1. Make sure Ollama is running (or let `start.bat` start it automatically if installed).
2. Double-click **`start.bat`** inside the project folder.

On first launch, `start.bat` automatically runs `npm install --include=dev --legacy-peer-deps`, builds the production frontend into `dist\`, starts Ollama if it is installed and not yet running, starts the Node.js backend (`server/index.ts`) in production mode on `http://127.0.0.1:3000`, and opens your browser. Subsequent launches skip the build and start immediately.

#### Updating on Windows (`update.bat`)

Run **`update.bat`** (or click the **Update** button in the in-app **Changelog** banner on Windows) to pull the latest GitHub release from `mtb-coding/foundry-ai`:

- Uses a fast Git delta update when `.git` is present, or downloads and mirrors the latest release ZIP otherwise.
- Preserves `.env`, `.foundry\` data, `node_modules`, databases, logs, and user-added files.
- Tracks shipped files via `.foundry\updater-manifest.json` (plus a GitHub tree fallback and built-in relocation cleanup) so moved or deleted upstream files are removed from their original locations. On non-git installs already on the latest version, running `update.bat` cleans up known retired paths without needing `--force`.
- Skips `npm install` when `package.json` / lockfiles have not changed, rebuilds `dist\`, and restarts Foundry automatically when launched from the UI.

Pass `--force` to reinstall the current release tag.

### Manual Setup (Command Prompt / macOS / Linux)

Use **Command Prompt (`cmd`)**, Git Bash, or a Unix terminal:

```bash
npm install --include=dev --legacy-peer-deps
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
npm install --include=dev --legacy-peer-deps
npm run dev
```

---

## Usage Guide

### 1. Local & Cloud Model Backends

- **Ollama:** When Foundry detects `http://127.0.0.1:11434`, it automatically switches from **Demo Mode** to **Local Ollama** and populates installed models in the composer dropdown. Open **Engine Settings** (`Ctrl+,` / `Cmd+,`) to:
  - Change the Ollama endpoint URL or switch between **Server Proxy (`/api/ollama`)** and **Direct Browser Fetch** (direct fetch requires `OLLAMA_ORIGINS="*" ollama serve`).
  - **Pull** new models with live progress, **monitor VRAM (`/api/ps`)**, **unload** models from GPU memory, or delete unused local models.
  - Tune thinking levels, `Temperature`, `Top P`, `num_ctx`, `Max Output Tokens`, auto context compaction, persistent memory, and custom **System Instructions**.
- **Managed `llama.cpp`:** Scan local GGUF folders, inspect GGUF metadata, auto-pair vision `mmproj` files, generate `llama-models.ini` presets, and start, stop, or monitor `llama-server` directly from **Engine Settings**.
- **OpenAI-Compatible & Cloud Providers:** Connect local OpenAI-compatible servers (LM Studio, vLLM, MLX via `OPENAI_COMPAT_API_KEY`) or optional server-side-only cloud API keys in `.env`: **Google Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, **Groq**, **DeepSeek**, **Mistral**, **xAI**, **Together**, or a **Custom OpenAI-compatible** endpoint (`CUSTOM_CLOUD_BASE_URL` / `CUSTOM_CLOUD_API_KEY`). API keys stay strictly on the server and are never exposed to the browser.

> **Note:** Demo Mode provides deterministic offline previews for exploring the UI without a running model backend.

---

### 2. Autonomous Agent Mode, Plan Mode & Deep Research

Toggle **Agent** in the prompt composer (enabled by default) so the model can inspect, execute, and verify work iteratively instead of guessing:

- **Workspace tools:** `list_files`, `read_file`, `search_code`, `semantic_search`, `write_file`, `patch_file`, `delete_file`, and `run_command` (strictly contained to the linked workspace/sandbox).
- **Execution & research tools:**
  - `run_python`: Sandboxed Python execution that captures stdout/stderr and generated charts/files (also runnable inline directly from Python code blocks in chat).
  - `web_search`, `fetch_url`, and `search_images`: SSRF-protected web research with inline citation pills.
  - `generate_image`: Opt-in image generation integrated with the **Library** gallery.
  - `ask_user`: Structured clarification prompts when requirements are ambiguous.
  - `memory_read` / `memory_write` / `memory_delete`: Manage persistent cross-session facts and project conventions.
- **MCP (Model Context Protocol):** Connect external MCP servers from **Engine Settings** to expose additional tools inside Agent Mode.
- **Modes & Workflows:** Switch between **Agent**, **Plan Mode**, **Deep Research**, and **Everyday Mode**, automate recurring tasks with **Routines**, invoke `SKILL.md` playbooks via `/` (**Skills**), and delegate scoped work to **Sub-Agents**.
- **Human-in-the-loop controls:** An **Agent Tool Steps** timeline shows arguments, duration, and output. Enable approval prompts in **Engine Settings** for shell commands, file deletions, or `<foundry_patch>` diffs, and steer an active turn mid-run with `Ctrl+Enter` / `Cmd+Enter`.

---

### 3. Surgical Search-and-Replace Patching

Instead of rewriting entire files, models can emit `<foundry_patch path="...">` blocks containing `SEARCH` / `REPLACE` hunks:

- Exact matching runs first, with indentation-tolerant line matching fallback for smaller local models.
- Each patch renders an inline red/green diff card with **Inspect**, **Revert**, and **Apply Patch / Retry Patch** controls.
- Review per-turn workspace diffs and revert individual turns cleanly when needed.

---

### 4. Multi-File Artifact Studio, Visual Diffs & Library

Generated `<artifact>` blocks open in the right-hand **Artifact Studio**:

- **Multi-File React TSX:** React artifacts can import modules directly from your workspace files (e.g., `./types/kanban` or `@/...`, `.ts`, `.tsx`, `.js`, `.jsx`, `.css`, and `.json`).
- **Live Previews:** Render **Mermaid** diagrams (with 1-click SVG download), **HTML**, **SVG**, **Markdown**, and **LaTeX** documents with Desktop / Tablet / Mobile viewport toggles.
- **Version History & Visual Diffs:** Every iteration on an artifact ID records selectable `v1`, `v2`, `v3` snapshots with code diffs and **Visual Artifact Compare**.
- **1-Click Error Repair:** Preview runtime and compile errors are captured in the bottom console bar with **Fix with Model** to send the stack trace back to chat.
- **Library View:** Browse saved artifacts and generated images across all sessions from the sidebar **Library**.

---

### 5. Workspace Workbench (Files, Code Blocks, Terminal, Git, Code Intel & RAG)

Open the Studio pane (`Ctrl+J` / `Cmd+J`) to work alongside chat:

- **Files & CodeMirror 6:** Syntax-highlighted editing for TypeScript, TSX, JavaScript, Python, HTML, CSS, JSON, and Markdown, plus a **Diff** view, drag-and-drop import, single-file upload, and `foundry-workspace.zip` export.
- **Link Local Folder:** Enter an absolute path (e.g., `D:\Projects\my-app` or `/home/user/project`) to sync edits, model writes, patches, and deletes back to disk with path-containment safety.
- **Code Block Ergonomics:** Code blocks longer than 35 lines auto-collapse to an 18-line preview with a fade gradient and **Show all** toggle, and include a 1-click **Studio** button to open deduplicated snippets (`snippets/`) directly in the CodeMirror editor. Headers use container queries so language tags stay untruncated even in narrow Split view.
- **Semantic Search (RAG):** Open **Semantic** inside **Files** (or **Engine Settings**) to pick an installed Ollama embedding model (`nomic-embed-text`, `mxbai-embed-large`, `bge-m3`, etc.), index files incrementally, search by natural language meaning, and auto-inject relevant code chunks into prompts.
- **Terminal, Git & Code Intel:** Run commands in the integrated **Terminal**, inspect status/diffs/commits in the **Git** panel, and navigate symbols and references via **Code Intel**.

---

### 6. Voice Mode & Image Generation

- **Voice Mode & Dictation:** Open full-screen **Voice Chat** for push-to-talk or hands-free barge-in conversations, plus inline composer dictation. Supports browser Web Speech as well as local OpenAI-compatible TTS/STT servers (Kokoro-FastAPI, Speaches, Orpheus, Piper, Whisper). Set `LOCAL_VOICE_API_KEY` (and optional `LOCAL_VOICE_ALLOWED_HOSTS`) in `.env` if your voice server requires auth.
- **Image Generation:** Enable **Image Generation** in Settings to unlock `generate_image` across **ComfyUI** (txt2img and img2img), **Automatic1111**, local **OpenAI-compatible** servers, **Ollama**, and cloud providers (**Gemini**, **OpenAI**, **xAI**, **Together**, **OpenRouter**, **Custom Cloud**). Generated images are saved to the **Library**.

---

### 7. Themes, Navigation, Persistence & Keyboard Shortcuts

- **Studio Theme Presets & Appearance:** Choose **Warm Studio**, **Nordic Slate**, **Botanical Ink**, or **Classic Monochrome** with **Auto (System)**, **Dark**, or **Light** appearance, zero-flash pre-paint restoration, and a gently animated ambient glow that stays active throughout conversations (automatically paused when `prefers-reduced-motion` is enabled).
- **Conversation Outline Rail:** Collapsed right-edge minimap ticks show hover previews and jump to any turn. Pin it (`Ctrl+Shift+O` / `Cmd+Shift+O`) for a full-height docked outline panel in Chat mode with scroll-spy and artifact/tool/image/error badges.
- **SQLite Persistence, Memory & Sessions:** Sessions, settings, files, routines, and memories persist locally in SQLite (`.foundry/`). Includes **Projects**, **Incognito** mode, **Auto Context Compaction** (60% / 72% / 85%) or manual **Compact Context**, `global` & `session` **Memory**, **Edit & Branch** turns, **Multimodal Vision**, and **Backup / Restore**.

#### Keyboard Shortcuts

Open the in-app shortcuts sheet anytime from the sidebar footer or with `Ctrl+/` / `Cmd+/` (or `?` outside text inputs).

| Action | Shortcut | Scope |
| :--- | :--- | :--- |
| Command palette | `Ctrl+K` / `Cmd+K` | Global |
| Toggle sidebar | `Ctrl+B` / `Cmd+B` | Global |
| New chat | `Alt+N` | Global |
| Open settings | `Ctrl+,` / `Cmd+,` | Global |
| Keyboard shortcuts reference | `Ctrl+/` / `Cmd+/` or `?` | Global |
| Find in conversation | `Ctrl+Shift+F` / `Cmd+Shift+F` | Chat |
| Toggle conversation outline | `Ctrl+Shift+O` / `Cmd+Shift+O` | Chat |
| Toggle Studio pane | `Ctrl+J` / `Cmd+J` | Workspace |
| Send message / steer | `Enter` | Composer |
| New line | `Shift+Enter` | Composer |
| Steer active agent turn | `Ctrl+Enter` / `Cmd+Enter` | Composer |
| Mention workspace file | `@` | Composer |
| Slash commands & skills | `/` | Composer |
| Talk / pause mic | `Space` | Voice Mode |
| Toggle mute | `M` | Voice Mode |
| Stop reply / close overlay | `Esc` | Global / Voice Mode |

---

## Project Structure

```text
foundry-ai/
├── server/
│   ├── index.ts          # Express backend entrypoint, static serving & proxy routes
│   ├── routes/           # Modular routers (imageGen, llamaCpp, releases, voice)
│   └── lib/              # Backend libraries & co-located tests (SQLite, sandbox, git, web, MCP, etc.)
├── src/
│   ├── App.tsx           # Main studio shell, layout, shortcuts & session orchestration
│   ├── components/       # Chat, Studio, Voice, Settings, Outline, Command Palette & modals
│   ├── utils/            # Parsers, agent runner, theme presets, shortcuts & unit tests
│   └── types/            # Shared TypeScript types
├── archive/              # Archived legacy Python backend (reference only)
├── start.bat             # Windows 1-click launcher
├── update.bat            # Windows release updater (Git fast-path or ZIP mirror)
└── .env.example          # Optional server-side environment variables
```

---

## Using Foundry from Another Device

Foundry accepts connections only from this computer by default. To allow other devices on your network, set `HOST=0.0.0.0` before you start `server/index.ts`, then open the link it prints:

```text
http://192.168.1.5:3000/?key=...
```

- **Anyone with the access key can run commands on this computer.** Share it only with people you trust.
- The connection is not encrypted, so use it only on networks you trust. For anything else, put an HTTPS reverse proxy in front, set `FOUNDRY_ACCESS_KEY`, and list the proxy's host name in `FOUNDRY_ALLOWED_HOSTS`. The proxy must pass on the original `Host` header and set `X-Forwarded-For` and `X-Forwarded-Proto`; without them, Foundry can mistake its requests for local ones.
- The key changes at every start. Set `FOUNDRY_ACCESS_KEY` (at least 16 characters) to keep the same one.
- This computer doesn't need the key when you open `http://localhost:3000`.
- Browsers allow the microphone only on HTTPS or localhost, so voice input doesn't work over plain HTTP.
- In development mode, artifact previews don't load on other devices. Use the production build.

---

## Running Tests & Type Checking

Run the full TypeScript test suite (server and frontend):
```bash
npm test
```

Run TypeScript type checking:
```bash
npm run lint
```

Or run targeted test files directly:
```bash
npx --yes tsx --test src/utils/harnessParser.test.ts src/utils/workspaceTree.test.ts src/utils/surgicalPatch.test.ts src/utils/agentRunner.test.ts src/utils/renderableTypes.test.ts src/utils/embeddings.test.ts src/utils/contextCompaction.test.ts src/utils/memoryStore.test.ts server/lib/localSecurity.test.ts server/lib/workspacePaths.test.ts server/routes/releases.test.ts
```

Archived legacy Python backend tests (kept in `archive/legacy-python-backend/` for reference):
```bash
PYTHONPATH=archive/legacy-python-backend python3 -m unittest -v backend_test
```

---

## Troubleshooting

- **Ollama shows "Unreachable":** Ensure `ollama serve` is running on `127.0.0.1:11434`. Use **Server Proxy (`/api/ollama`)** transport (default) to avoid browser CORS blocks.
- **`ERESOLVE` during `npm install`:** Included `.npmrc` sets `legacy-peer-deps=true`; if installing manually, pass `--legacy-peer-deps`.
- **Blank page on Windows:** Always open the app via `http://127.0.0.1:3000` served by `server/index.ts` (never double-click `dist\index.html` directly as a `file://` URL).
- **`.env` keys not picked up:** Cloud and voice API keys in `.env` are read server-side only; restart Foundry after editing `.env`.
- **Leftover files after an older ZIP update:** Run the latest `update.bat` once (or `update.bat --force` to reinstall the current release tag) so `prune-retired` removes previously moved files safely.
- **Local server bind:** `server/index.ts` listens on `127.0.0.1` by default. Workspace and model-management routes require a per-launch `X-Foundry-Token` header, which the server injects into the served page. To open Foundry from other devices, see [Using Foundry from Another Device](#using-foundry-from-another-device).
