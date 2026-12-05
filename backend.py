"""
Foundry — Zero-dependency Python Backend & Local Ollama Proxy
Serves the built frontend (dist/) and proxies streaming /api/ollama/* requests
to a local or remote Ollama daemon without CORS issues.

Usage:
  python backend.py
"""

from __future__ import annotations

import json
import mimetypes
import os
import sys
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

# Ensure ES modules and stylesheets never inherit broken Windows registry MIME types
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


class FoundryHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, format: str, *args: object) -> None:
        # Clean concise request logging
        sys.stdout.write(f"[foundry] {self.address_string()} - {format % args}\n")

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> bytes:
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
            return
        self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/ollama/show":
            self._handle_ollama_show()
        elif parsed.path == "/api/ollama/chat":
            self._handle_ollama_stream("/api/chat")
        elif parsed.path == "/api/ollama/pull":
            self._handle_ollama_stream("/api/pull")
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
                {
                    "ok": False,
                    "endpoint": base,
                    "error": f"Ollama responded with HTTP {err.code}",
                },
            )
        except Exception as err:
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": False,
                    "endpoint": base,
                    "error": str(err) or "Unable to reach Ollama daemon",
                },
            )

    def _handle_ollama_show(self) -> None:
        base = self._get_ollama_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Ollama URL"})
            return

        body = self._read_body()
        req = urllib.request.Request(
            f"{base}/api/show",
            data=body,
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
        except urllib.error.HTTPError as err:
            err_body = err.read()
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

        body = self._read_body()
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

    def _serve_static(self, req_path: str) -> None:
        if not DIST_DIR.exists():
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "error": "Frontend build (dist/) not found. Run 'npm install && npm run build' or launch via start.bat."
                },
            )
            return

        clean = req_path.lstrip("/") or "index.html"
        target = (DIST_DIR / clean).resolve()

        # Prevent directory traversal outside dist/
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
