"""
Foundry — Zero-dependency Python Backend & Local Ollama Proxy (Python 3.13)
Serves the built frontend (dist/), proxies /api/ollama/* endpoints, and provides
contained local workspace disk sync + command execution.

Usage:
  python backend.py
"""

from __future__ import annotations

import hmac
import json
import mimetypes
import os
import re
import secrets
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
FOUNDRY_TOKEN = secrets.token_hex(32)
LOOPBACK_HOSTS = {"localhost", "127.0.0.1"}
LOOPBACK_BIND_HOSTS = {"127.0.0.1", "localhost", "::1"}
TOKEN_PROTECTED_PATHS = {
    "/api/ollama/unload",
    "/api/ollama/delete",
    "/api/ollama/pull",
}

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


def is_loopback_bind_host(host: str) -> bool:
    return host.strip().lower() in LOOPBACK_BIND_HOSTS


def requires_foundry_token(pathname: str) -> bool:
    return pathname.startswith("/api/workspace/") or pathname in TOKEN_PROTECTED_PATHS


def parse_host_header(host_header: str | None) -> tuple[str, str | None] | None:
    if not isinstance(host_header, str):
        return None
    host = host_header.strip().lower()
    if not host:
        return None
    if host.startswith("["):
        end = host.find("]")
        if end == -1:
            return None
        hostname = host[1:end]
        rest = host[end + 1 :]
        if rest and not rest.startswith(":"):
            return None
        port = rest[1:] if rest.startswith(":") else None
        if port is not None and not port.isdigit():
            return None
        return hostname, port
    colon = host.rfind(":")
    if colon != -1 and host[colon + 1 :].isdigit():
        return host[:colon], host[colon + 1 :]
    return host, None


def is_allowed_api_host(host_header: str | None, port: int = PORT) -> bool:
    parsed = parse_host_header(host_header)
    if parsed is None:
        return False
    hostname, parsed_port = parsed
    if hostname not in LOOPBACK_HOSTS:
        return False
    if parsed_port is not None and parsed_port != str(port):
        return False
    return True


def is_allowed_api_origin(origin: str | None, port: int = PORT) -> bool:
    if origin is None or origin == "":
        return True
    try:
        parsed = urllib.parse.urlparse(origin)
    except Exception:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    if parsed.hostname.lower() not in LOOPBACK_HOSTS:
        return False
    actual_port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return str(actual_port) == str(port)


def tokens_match(provided: str | None, expected: str = FOUNDRY_TOKEN) -> bool:
    if not isinstance(provided, str) or not isinstance(expected, str):
        return False
    return hmac.compare_digest(provided, expected)


def inject_foundry_token(html: str, token: str = FOUNDRY_TOKEN) -> str:
    meta = f'<meta name="foundry-token" content="{token}">'
    if re.search(r'<meta\s+name=["\']foundry-token["\']', html, flags=re.I):
        return re.sub(r'<meta\s+name=["\']foundry-token["\'][^>]*>', meta, html, count=1, flags=re.I)
    if re.search(r"<head[^>]*>", html, flags=re.I):
        return re.sub(r"<head([^>]*)>", lambda m: f"<head{m.group(1)}>\n    {meta}", html, count=1, flags=re.I)
    return f"{meta}\n{html}"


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

def is_unsafe_relative_path(rel_path: str) -> bool:
    raw = rel_path.strip()
    if not raw:
        return True
    if Path(raw).is_absolute() or raw.startswith(("/", "\\")):
        return True
    if len(raw) >= 3 and raw[0].isalpha() and raw[1] == ":" and raw[2] in "/\\":
        return True
    if "\0" in raw:
        return True
    return any(part == ".." for part in raw.replace("\\", "/").split("/"))


def delete_workspace_file(directory: str, rel_path: str) -> tuple[int, dict]:
    dir_name = directory.strip()
    rel = rel_path.strip()
    if not dir_name or not rel:
        return HTTPStatus.BAD_REQUEST, {"ok": False, "error": "directory and path are required."}
    if is_unsafe_relative_path(rel):
        return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."}

    root = Path(dir_name)
    try:
        resolved_root = Path(os.path.realpath(root))
    except OSError:
        return HTTPStatus.NOT_FOUND, {"ok": False, "error": "Directory not found."}
    if not resolved_root.is_dir():
        return HTTPStatus.NOT_FOUND, {"ok": False, "error": "Directory not found."}

    clean_rel = rel.replace("\\", "/").lstrip("/")
    joined = Path(os.path.abspath(str(resolved_root / clean_rel)))

    if joined == resolved_root:
        return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Cannot delete the workspace root."}
    if resolved_root not in joined.parents:
        return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."}

    try:
        lst = joined.lstat()
    except FileNotFoundError:
        return HTTPStatus.NOT_FOUND, {"ok": False, "error": "File not found."}
    except OSError as err:
        return HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)}

    import stat as stat_mod

    if stat_mod.S_ISDIR(lst.st_mode) and not stat_mod.S_ISLNK(lst.st_mode):
        return HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Cannot delete directories."}

    try:
        real_target = Path(os.path.realpath(joined))
        if real_target == resolved_root:
            return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Cannot delete the workspace root."}
        if resolved_root not in real_target.parents:
            return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."}
        if real_target.is_dir():
            return HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Cannot delete directories."}
    except OSError:
        if stat_mod.S_ISLNK(lst.st_mode):
            link = os.readlink(joined)
            resolved_link = Path(os.path.abspath(str(joined.parent / link)))
            if resolved_link == resolved_root or resolved_root not in resolved_link.parents:
                return HTTPStatus.FORBIDDEN, {"ok": False, "error": "Path escapes bound workspace directory."}
        else:
            return HTTPStatus.NOT_FOUND, {"ok": False, "error": "File not found."}

    try:
        os.unlink(joined)
        return HTTPStatus.OK, {"ok": True}
    except OSError as err:
        return HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)}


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

    def _listen_port(self) -> int:
        try:
            return int(self.server.server_address[1])
        except Exception:
            return PORT

    def _guard_api(self, pathname: str) -> bool:
        if not pathname.startswith("/api"):
            return True
        listen_port = self._listen_port()
        if not is_allowed_api_host(self.headers.get("Host"), listen_port):
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden host"})
            return False
        origin = self.headers.get("Origin")
        if origin and not is_allowed_api_origin(origin, listen_port):
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden origin"})
            return False
        if requires_foundry_token(pathname) and not tokens_match(self.headers.get("X-Foundry-Token")):
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
            return False
        return True

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if not self._guard_api(parsed.path):
            return
        if parsed.path == "/api/ollama/health":
            self._handle_ollama_health()
        elif parsed.path == "/api/ollama/ps":
            self._handle_ollama_ps()
        else:
            self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if not self._guard_api(parsed.path):
            return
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
        status, body = delete_workspace_file(directory, rel_path)
        self._send_json(status, body)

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
        if target.name == "index.html":
            content = inject_foundry_token(content.decode("utf-8")).encode("utf-8")
            mime = "text/html; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


def main() -> None:
    if not DIST_DIR.exists():
        print("[foundry] Warning: dist/ folder not found. Run 'npm run build' first.")

    if not is_loopback_bind_host(HOST):
        print(
            f"[foundry] Warning: HOST is set to {HOST}, which is not a loopback address. "
            "Workspace and model-management APIs will be reachable on that interface."
        )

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
