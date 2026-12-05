"""
Foundry — Zero-dependency Python Backend & Local Ollama Proxy (Python 3.13)
Serves the built frontend (dist/), proxies /api/ollama/* endpoints, and provides
contained local workspace disk sync + command execution.

Usage:
  python backend.py
"""

from __future__ import annotations

import json
import mimetypes
import os
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DIST_DIR = ROOT_DIR / "dist"
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "127.0.0.1")

IGNORED_DIRS = {
    "node_modules",
    ".git",
    "dist",
    "build",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
    ".playwright-cli",
}

BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".tar", ".gz",
    ".exe", ".dll", ".so", ".dylib", ".bin", ".woff", ".woff2", ".ttf", ".mp3", ".mp4",
}

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
}


class FoundryHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def normalize_ollama_base(raw_url: str | None) -> str | None:
    candidate = (raw_url or DEFAULT_OLLAMA_URL).strip().rstrip("/")
    try:
        parsed = urllib.parse.urlparse(candidate)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return None
        return f"{parsed.scheme}://{parsed.netloc}"
    except Exception:
        return None


def resolve_contained_path(root_dir: str, rel_path: str) -> Path | None:
    root = Path(root_dir).resolve()
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    target = (root / clean_rel).resolve()
    if target != root and root not in target.parents:
        return None
    return target


def scan_directory_files(root_dir: str, max_files: int = 400) -> dict[str, str]:
    files: dict[str, str] = {}
    root = Path(root_dir).resolve()

    for current_dir, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for fname in filenames:
            if len(files) >= max_files:
                return files
            fpath = Path(current_dir) / fname
            if fpath.suffix.lower() in BINARY_EXTS:
                continue
            try:
                if fpath.stat().st_size > 512 * 1024:
                    continue
                rel = fpath.relative_to(root).as_posix()
                files[rel] = fpath.read_text(encoding="utf-8")
            except Exception:
                continue
    return files


class FoundryHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, format: str, *args: object) -> None:
        sys.stdout.write(f"[foundry] {self.address_string()} - {format % args}\n")

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def _read_raw_body(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0") or "0")
        return self.rfile.read(length) if length > 0 else b""

    def _get_ollama_base(self) -> str | None:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        raw = self.headers.get("x-ollama-url") or (qs.get("url", [None])[0])
        return normalize_ollama_base(raw)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/ollama/health":
            self._handle_ollama_health()
        elif parsed.path == "/api/ollama/ps":
            self._handle_ollama_ps()
        else:
            self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/ollama/show":
            self._handle_ollama_forward("/api/show", "POST")
        elif parsed.path == "/api/ollama/embed":
            self._handle_ollama_forward("/api/embed", "POST", timeout=60.0)
        elif parsed.path == "/api/ollama/embeddings":
            self._handle_ollama_forward("/api/embeddings", "POST", timeout=60.0)
        elif parsed.path == "/api/ollama/unload":
            self._handle_ollama_unload()
        elif parsed.path == "/api/ollama/delete":
            self._handle_ollama_forward("/api/delete", "DELETE")
        elif parsed.path == "/api/ollama/chat":
            self._handle_ollama_stream("/api/chat")
        elif parsed.path == "/api/ollama/pull":
            self._handle_ollama_stream("/api/pull")
        elif parsed.path == "/api/workspace/bind":
            self._handle_workspace_bind()
        elif parsed.path == "/api/workspace/write":
            self._handle_workspace_write()
        elif parsed.path == "/api/workspace/delete":
            self._handle_workspace_delete()
        elif parsed.path == "/api/workspace/exec":
            self._handle_workspace_exec()
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

    def _handle_ollama_health(self) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Invalid Ollama URL. Must use http:// or https://"},
            )
            return

        version: str | None = None
        try:
            with urllib.request.urlopen(f"{base}/api/version", timeout=3.0) as v_res:
                v_data = json.loads(v_res.read().decode("utf-8"))
                version = v_data.get("version")
        except Exception:
            version = None

        try:
            with urllib.request.urlopen(f"{base}/api/tags", timeout=3.5) as t_res:
                t_data = json.loads(t_res.read().decode("utf-8"))
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "endpoint": base,
                        "version": version,
                        "models": t_data.get("models", []),
                    },
                )
        except urllib.error.HTTPError as err:
            self._send_json(
                HTTPStatus.OK,
                {"ok": False, "endpoint": base, "error": f"Ollama responded with HTTP {err.code}"},
            )
        except Exception as err:
            self._send_json(
                HTTPStatus.OK,
                {"ok": False, "endpoint": base, "error": str(err) or "Unable to reach Ollama daemon"},
            )

    def _handle_ollama_ps(self) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"models": []})
            return
        try:
            with urllib.request.urlopen(f"{base}/api/ps", timeout=4.0) as res:
                raw = res.read()
                self.send_response(res.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        except Exception:
            self._send_json(HTTPStatus.OK, {"models": []})

    def _handle_ollama_unload(self) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Ollama URL"})
            return
        payload = self._read_json_body()
        req = urllib.request.Request(
            f"{base}/api/generate",
            data=json.dumps({"model": payload.get("model"), "keep_alive": 0}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10.0) as res:
                raw = res.read()
                self.send_response(res.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        except Exception as err:
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(err)})

    def _handle_ollama_forward(self, upstream_path: str, method: str, timeout: float = 10.0) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Ollama URL"})
            return

        body = self._read_raw_body()
        req = urllib.request.Request(
            f"{base}{upstream_path}",
            data=body,
            headers={"Content-Type": "application/json"},
            method=method,
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read() or b"{}"
                self.send_response(res.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        except urllib.error.HTTPError as err:
            err_body = err.read() or b"{}"
            self.send_response(err.code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(err_body)))
            self.end_headers()
            self.wfile.write(err_body)
        except Exception as err:
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(err)})

    def _handle_ollama_stream(self, upstream_path: str) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Ollama URL"})
            return

        body = self._read_raw_body()
        req = urllib.request.Request(
            f"{base}{upstream_path}",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            upstream = urllib.request.urlopen(req, timeout=300.0)
        except urllib.error.HTTPError as err:
            text = err.read().decode("utf-8", errors="replace")
            self._send_json(err.code, {"error": text or f"Ollama HTTP {err.code}"})
            return
        except Exception as err:
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(err) or "Failed to connect to Ollama"})
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.end_headers()

        try:
            with upstream:
                while True:
                    line = upstream.readline()
                    if not line:
                        break
                    self.wfile.write(line)
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _handle_workspace_bind(self) -> None:
        data = self._read_json_body()
        raw_dir = str(data.get("directory") or "").strip()
        if not raw_dir:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Directory path is required."})
            return
        resolved = Path(raw_dir).resolve()
        if not resolved.is_dir():
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Directory not found: {resolved}"})
            return
        files = scan_directory_files(str(resolved))
        self._send_json(HTTPStatus.OK, {"ok": True, "directory": str(resolved), "files": files})

    def _handle_workspace_write(self) -> None:
        data = self._read_json_body()
        directory = str(data.get("directory") or "").strip()
        rel_path = str(data.get("path") or "").strip()
        content = str(data.get("content") if data.get("content") is not None else "")
        if not directory or not rel_path:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "directory and path are required."})
            return
        target = resolve_contained_path(directory, rel_path)
        if not target:
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."})
            return
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
            self._send_json(HTTPStatus.OK, {"ok": True, "path": rel_path})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_workspace_delete(self) -> None:
        data = self._read_json_body()
        directory = str(data.get("directory") or "").strip()
        rel_path = str(data.get("path") or "").strip()
        if not directory or not rel_path:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "directory and path are required."})
            return
        target = resolve_contained_path(directory, rel_path)
        if not target:
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."})
            return
        try:
            if target.is_file():
                target.unlink()
            self._send_json(HTTPStatus.OK, {"ok": True})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_workspace_exec(self) -> None:
        data = self._read_json_body()
        command = str(data.get("command") or "").strip()
        directory = str(data.get("directory") or "").strip()
        files = data.get("files") or {}

        if not command:
            self._send_json(HTTPStatus.BAD_REQUEST, {"exitCode": 1, "stdout": "", "stderr": "Empty command"})
            return

        if directory and Path(directory).is_dir():
            cwd = str(Path(directory).resolve())
            self._run_subprocess(command, cwd)
            return

        with tempfile.TemporaryDirectory(prefix="foundry-exec-") as tmp_dir:
            if isinstance(files, dict):
                for rel, content in files.items():
                    target = resolve_contained_path(tmp_dir, str(rel))
                    if target:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_text(str(content), encoding="utf-8")
            self._run_subprocess(command, tmp_dir)

    def _run_subprocess(self, command: str, cwd: str) -> None:
        try:
            proc = subprocess.run(
                command,
                cwd=cwd,
                shell=True,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "exitCode": proc.returncode,
                    "stdout": proc.stdout[:100000],
                    "stderr": proc.stderr[:100000],
                },
            )
        except subprocess.TimeoutExpired:
            self._send_json(HTTPStatus.OK, {"exitCode": 124, "stdout": "", "stderr": "Command timed out after 15s."})
        except Exception as err:
            self._send_json(HTTPStatus.OK, {"exitCode": 1, "stdout": "", "stderr": str(err)})

    def _serve_static(self, req_path: str) -> None:
        if not DIST_DIR.exists():
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Frontend build (dist/) not found. Run 'npm run build' or launch via start.bat."},
            )
            return

        clean = req_path.lstrip("/") or "index.html"
        target = (DIST_DIR / clean).resolve()

        if not str(target).startswith(str(DIST_DIR.resolve())) or not target.is_file():
            target = DIST_DIR / "index.html"

        ext = target.suffix.lower()
        mime = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(str(target))[0]
        content = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


def main() -> None:
    if not DIST_DIR.exists():
        print("[foundry] Warning: dist/ folder not found. Run 'npm run build' first.")

    server = FoundryHTTPServer((HOST, PORT), FoundryHandler)
    url = f"http://{HOST}:{PORT}"
    print(f"Foundry Python {sys.version.split()[0]} backend running at {url}")
    print("Press Ctrl+C to stop.")

    if os.environ.get("FOUNDRY_NO_BROWSER") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Foundry server...")
        server.server_close()


if __name__ == "__main__":
    main()
