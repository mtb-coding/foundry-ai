"""
Foundry — Zero-dependency Python Backend & Local Ollama Proxy (Python 3.13)
Serves the built frontend (dist/), proxies /api/ollama/* endpoints, and provides
contained local workspace disk sync + command execution.

Usage:
  python backend.py
"""

from __future__ import annotations

import base64
import gzip
import hmac
import html as html_mod
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import shutil
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DIST_DIR = ROOT_DIR / "dist"
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "127.0.0.1")
FOUNDRY_TOKEN = secrets.token_hex(32)
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
LOOPBACK_BIND_HOSTS = {"127.0.0.1", "localhost", "::1"}
TOKEN_PROTECTED_PATHS = {
    "/api/ollama/health",
    "/api/ollama/ps",
    "/api/ollama/show",
    "/api/ollama/embed",
    "/api/ollama/embeddings",
    "/api/ollama/chat",
    "/api/ollama/unload",
    "/api/ollama/delete",
    "/api/ollama/pull",
    "/api/voice/health",
    "/api/voice/tts",
    "/api/voice/stt",
}
MAX_REQUEST_BODY_BYTES = 50 * 1024 * 1024
ALLOWED_TTS_FORMATS = {"mp3", "wav", "opus", "ogg", "flac", "aac"}
ALLOWED_STT_MIMES = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/flac": "flac",
}
MAX_TTS_RESPONSE_BYTES = 25 * 1024 * 1024
MAX_STT_AUDIO_BYTES = 15 * 1024 * 1024
VOICE_MODEL_HINT_RE = re.compile(
    r"(?:^|[:/_-])(lfm[\d.]*-?audio|phonon|kokoro|orpheus|piper|bark|parler|chatterbox|f5-?tts|xtts|cosyvoice|whisper|tts|speech|voice|audio)(?:$|[:/_-])",
    re.IGNORECASE,
)
SAFE_STT_LANGUAGE_RE = re.compile(r"^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$")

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
    return pathname.startswith("/api/")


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


def _is_blocked_ollama_host(raw_host: str) -> bool:
    host = raw_host.strip().lower().strip("[]").rstrip(".")
    if not host:
        return True
    if host in (
        "0.0.0.0",
        "::",
        "::0",
        "metadata.google.internal",
        "metadata.goog",
        "instance-data",
        "instance-data.ec2.internal",
    ):
        return True
    if host.startswith("169.254."):
        return True
    if re.match(r"^fe[89ab][0-9a-f]:", host):
        return True
    v4_dotted = re.match(r"^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$", host)
    if v4_dotted:
        mapped = v4_dotted.group(1)
        if mapped == "0.0.0.0" or mapped.startswith("169.254."):
            return True
    v4_hex = re.match(r"^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$", host)
    if v4_hex:
        hi = int(v4_hex.group(1), 16)
        lo = int(v4_hex.group(2), 16)
        if (hi == 0 and lo == 0) or hi == 0xA9FE:
            return True
    return False


def normalize_ollama_base(raw_url: str | None) -> str | None:
    candidate = (raw_url or DEFAULT_OLLAMA_URL).strip().rstrip("/")
    try:
        parsed = urllib.parse.urlparse(candidate)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return None
        if parsed.username or parsed.password:
            return None
        if _is_blocked_ollama_host(parsed.hostname or ""):
            return None
        return f"{parsed.scheme}://{parsed.netloc}"
    except Exception:
        return None


def normalize_openai_base(raw_url: str | None, default_url: str = "http://127.0.0.1:1234/v1") -> str | None:
    candidate = (raw_url or default_url).strip().rstrip("/")
    try:
        parsed = urllib.parse.urlparse(candidate)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return None
        if parsed.username or parsed.password:
            return None
        if _is_blocked_ollama_host(parsed.hostname or ""):
            return None
        clean_path = (parsed.path or "").rstrip("/")
        return f"{parsed.scheme}://{parsed.netloc}{clean_path}"
    except Exception:
        return None


def sanitize_stt_language_param(raw: object) -> str | None:
    """Sanitize optional STT language hint (BCP-47 / ISO-639-1) for Whisper/Ollama."""
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip().replace("_", "-")
    if not cleaned or cleaned.lower() == "auto":
        return None
    if not SAFE_STT_LANGUAGE_RE.match(cleaned):
        return None
    return cleaned.split("-", 1)[0].lower()


def normalize_safe_voice_base(raw_url: str | None) -> str | None:
    """Validate a local voice server base URL; empty/missing URLs return None."""
    candidate = (raw_url or "").strip().rstrip("/")
    if not candidate:
        return None
    return normalize_openai_base(candidate, "")


def is_loopback_voice_hostname(raw_host: str) -> bool:
    host = raw_host.strip().lower().strip("[]").rstrip(".")
    if not host:
        return False
    if host in LOOPBACK_HOSTS or host.endswith(".localhost"):
        return True
    if re.match(r"^127\.\d+\.\d+\.\d+$", host):
        return True
    v4_dotted = re.match(r"^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$", host)
    if v4_dotted and v4_dotted.group(1).startswith("127."):
        return True
    v4_hex = re.match(r"^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$", host)
    if v4_hex:
        hi = int(v4_hex.group(1), 16)
        if ((hi >> 8) & 255) == 127:
            return True
    return False


def is_voice_api_key_allowed_for_target(
    target_base_url: str,
    env: dict[str, str] | os._Environ[str] | None = None,
) -> bool:
    """Allow forwarding LOCAL_VOICE_API_KEY only to loopback or LOCAL_VOICE_ALLOWED_HOSTS."""
    active_env = os.environ if env is None else env
    try:
        parsed = urllib.parse.urlparse(target_base_url)
        if not parsed.hostname:
            return False
        if is_loopback_voice_hostname(parsed.hostname):
            return True

        raw_allowlist = (active_env.get("LOCAL_VOICE_ALLOWED_HOSTS") or "").strip()
        if not raw_allowlist:
            return False

        target_host = parsed.hostname.lower().strip("[]")
        target_host_port = parsed.netloc.lower()
        target_origin = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"

        for raw_entry in raw_allowlist.split(","):
            entry = raw_entry.strip().lower().rstrip("/")
            if not entry:
                continue
            if entry in (target_origin, target_host_port, target_host):
                return True
            if entry.startswith(("http://", "https://")):
                try:
                    allowed = urllib.parse.urlparse(entry)
                    if allowed.scheme and allowed.netloc:
                        allowed_origin = f"{allowed.scheme.lower()}://{allowed.netloc.lower()}"
                        if allowed_origin == target_origin:
                            return True
                except Exception:
                    continue
        return False
    except Exception:
        return False


def _build_voice_auth_headers(
    target_base_url: str,
    extra: dict[str, str] | None = None,
    env: dict[str, str] | os._Environ[str] | None = None,
) -> dict[str, str]:
    active_env = os.environ if env is None else env
    headers: dict[str, str] = dict(extra or {})
    voice_api_key = (active_env.get("LOCAL_VOICE_API_KEY") or "").strip()
    if voice_api_key and is_voice_api_key_allowed_for_target(target_base_url, active_env):
        headers["Authorization"] = f"Bearer {voice_api_key}"
    return headers


def _build_multipart_form_data(
    fields: list[tuple[str, str]],
    file_field: tuple[str, str, str, bytes],
) -> tuple[str, bytes]:
    """Encode a multipart/form-data body using only Python stdlib."""
    boundary = f"----FoundryVoiceBoundary{secrets.token_hex(16)}"
    parts: list[bytes] = []
    for name, value in fields:
        safe_name = name.replace('"', "").replace("\r", "").replace("\n", "")
        parts.append(f"--{boundary}\r\n".encode("ascii"))
        parts.append(f'Content-Disposition: form-data; name="{safe_name}"\r\n\r\n'.encode("utf-8"))
        parts.append(value.encode("utf-8"))
        parts.append(b"\r\n")
    field_name, filename, content_type, data = file_field
    safe_field = field_name.replace('"', "").replace("\r", "").replace("\n", "")
    safe_filename = filename.replace('"', "").replace("\r", "").replace("\n", "")
    safe_ctype = content_type.replace("\r", "").replace("\n", "") or "application/octet-stream"
    parts.append(f"--{boundary}\r\n".encode("ascii"))
    parts.append(
        f'Content-Disposition: form-data; name="{safe_field}"; filename="{safe_filename}"\r\n'.encode("utf-8")
    )
    parts.append(f"Content-Type: {safe_ctype}\r\n\r\n".encode("ascii"))
    parts.append(data)
    parts.append(f"\r\n--{boundary}--\r\n".encode("ascii"))
    return f"multipart/form-data; boundary={boundary}", b"".join(parts)



def _build_history_snippet(content: str, query: str, max_len: int = 180) -> str:
    clean = re.sub(r"\s+", " ", content or "").strip()
    if len(clean) <= max_len:
        return clean
    lower = clean.lower()
    terms = [t for t in query.lower().split() if len(t) >= 2]
    idx = -1
    for t in terms:
        pos = lower.find(t)
        if pos != -1 and (idx == -1 or pos < idx):
            idx = pos
    if idx == -1:
        return clean[: max_len - 1] + "…"
    start = max(0, idx - 50)
    end = min(len(clean), start + max_len)
    return ("…" if start > 0 else "") + clean[start:end] + ("…" if end < len(clean) else "")


class FoundrySqliteStore:
    def __init__(self, db_path: str | Path | None = None) -> None:
        target = str(db_path) if db_path else str(ROOT_DIR / ".foundry" / "foundry.db")
        self.db_path = target
        self._lock = threading.Lock()
        self.fts_available = False
        if target != ":memory:":
            Path(target).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(target, check_same_thread=False)
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.executescript(
                """
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;

                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT 0,
                    project_id TEXT,
                    data_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS workspace_files (
                    session_id TEXT NOT NULL,
                    path TEXT NOT NULL,
                    language TEXT NOT NULL DEFAULT 'plaintext',
                    updated_at INTEGER NOT NULL DEFAULT 0,
                    content TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (session_id, path)
                );
                CREATE TABLE IF NOT EXISTS checkpoints (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    label TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL DEFAULT 0,
                    data_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS routines (
                    id TEXT PRIMARY KEY,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    next_run_at INTEGER NOT NULL DEFAULT 0,
                    data_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS routine_runs (
                    id TEXT PRIMARY KEY,
                    routine_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    started_at INTEGER NOT NULL,
                    finished_at INTEGER,
                    data_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS kv_store (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS messages_index (
                    session_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    session_title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    timestamp INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (session_id, message_id)
                );
                """
            )
            try:
                cur.execute(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                        session_id UNINDEXED,
                        message_id UNINDEXED,
                        role UNINDEXED,
                        timestamp UNINDEXED,
                        session_title,
                        content
                    )
                    """
                )
                self.fts_available = True
            except Exception:
                self.fts_available = False
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def get_kv(self, key: str):
        with self._lock:
            row = self._conn.execute("SELECT value_json FROM kv_store WHERE key = ?", (key,)).fetchone()
            if not row:
                return None
            try:
                return json.loads(row[0])
            except Exception:
                return None

    def save_kv(self, key: str, value) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO kv_store (key, value_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                """,
                (key, json.dumps(value), int(time.time() * 1000)),
            )
            self._conn.commit()

    def get_all_kv(self) -> dict:
        with self._lock:
            rows = self._conn.execute("SELECT key, value_json FROM kv_store").fetchall()
            out = {}
            for k, v in rows:
                try:
                    out[k] = json.loads(v)
                except Exception:
                    pass
            return out

    def get_sessions(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute("SELECT data_json FROM sessions ORDER BY updated_at DESC").fetchall()
            out = []
            for (raw,) in rows:
                try:
                    out.append(json.loads(raw))
                except Exception:
                    pass
            return out

    def save_sessions(self, sessions: list[dict]) -> None:
        with self._lock:
            cur = self._conn.cursor()
            incoming_ids: set[str] = set()
            for s in sessions:
                if not isinstance(s, dict) or not isinstance(s.get("id"), str) or not s["id"]:
                    continue
                sid = s["id"]
                incoming_ids.add(sid)
                title = str(s.get("title") or "Untitled")
                updated_at = int(s.get("updatedAt") or int(time.time() * 1000))
                project_id = s.get("projectId") if isinstance(s.get("projectId"), str) else None
                cur.execute(
                    """
                    INSERT INTO sessions (id, title, updated_at, project_id, data_json)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        title = excluded.title,
                        updated_at = excluded.updated_at,
                        project_id = excluded.project_id,
                        data_json = excluded.data_json
                    """,
                    (sid, title, updated_at, project_id, json.dumps(s)),
                )
                cur.execute("DELETE FROM workspace_files WHERE session_id = ?", (sid,))
                ws_files = s.get("files") or s.get("workspaceFiles")
                if isinstance(ws_files, dict):
                    for fpath, fobj in ws_files.items():
                        if not isinstance(fobj, dict):
                            continue
                        cur.execute(
                            """
                            INSERT OR REPLACE INTO workspace_files (session_id, path, language, updated_at, content)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (
                                sid,
                                str(fpath),
                                str(fobj.get("language") or "plaintext"),
                                int(fobj.get("updatedAt") or updated_at),
                                str(fobj.get("content") or ""),
                            ),
                        )
                cur.execute("DELETE FROM checkpoints WHERE session_id = ?", (sid,))
                cps = s.get("checkpoints")
                if isinstance(cps, list):
                    for cp in cps:
                        if not isinstance(cp, dict) or not isinstance(cp.get("id"), str):
                            continue
                        cur.execute(
                            """
                            INSERT OR REPLACE INTO checkpoints (id, session_id, label, created_at, data_json)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (
                                cp["id"],
                                sid,
                                str(cp.get("label") or ""),
                                int(cp.get("createdAt") or updated_at),
                                json.dumps(cp),
                            ),
                        )
                cur.execute("DELETE FROM messages_index WHERE session_id = ?", (sid,))
                if self.fts_available:
                    cur.execute("DELETE FROM messages_fts WHERE session_id = ?", (sid,))
                msgs = s.get("messages")
                if isinstance(msgs, list):
                    for msg in msgs:
                        if not isinstance(msg, dict) or not isinstance(msg.get("content"), str):
                            continue
                        content = msg["content"]
                        if not content.strip():
                            continue
                        ts = int(msg.get("createdAt") or msg.get("timestamp") or updated_at)
                        mid = str(msg.get("id") or f"{sid}-{ts}")
                        role = str(msg.get("role") or "user")
                        cur.execute(
                            """
                            INSERT OR REPLACE INTO messages_index (session_id, message_id, role, session_title, content, timestamp)
                            VALUES (?, ?, ?, ?, ?, ?)
                            """,
                            (sid, mid, role, title, content, ts),
                        )
                        if self.fts_available:
                            cur.execute(
                                """
                                INSERT INTO messages_fts (session_id, message_id, role, timestamp, session_title, content)
                                VALUES (?, ?, ?, ?, ?, ?)
                                """,
                                (sid, mid, role, str(ts), title, content),
                            )
            existing = [row[0] for row in cur.execute("SELECT id FROM sessions").fetchall()]
            for old_id in existing:
                if old_id not in incoming_ids:
                    cur.execute("DELETE FROM sessions WHERE id = ?", (old_id,))
                    cur.execute("DELETE FROM workspace_files WHERE session_id = ?", (old_id,))
                    cur.execute("DELETE FROM checkpoints WHERE session_id = ?", (old_id,))
                    cur.execute("DELETE FROM messages_index WHERE session_id = ?", (old_id,))
                    if self.fts_available:
                        cur.execute("DELETE FROM messages_fts WHERE session_id = ?", (old_id,))
            self._conn.commit()

    def get_routines(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute("SELECT data_json FROM routines ORDER BY next_run_at ASC").fetchall()
            out = []
            for (raw,) in rows:
                try:
                    out.append(json.loads(raw))
                except Exception:
                    pass
            return out

    def save_routines(self, routines: list[dict]) -> None:
        with self._lock:
            cur = self._conn.cursor()
            incoming_ids: set[str] = set()
            for r in routines:
                if not isinstance(r, dict) or not isinstance(r.get("id"), str) or not r["id"]:
                    continue
                rid = r["id"]
                incoming_ids.add(rid)
                cur.execute(
                    """
                    INSERT INTO routines (id, enabled, next_run_at, data_json)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        enabled = excluded.enabled,
                        next_run_at = excluded.next_run_at,
                        data_json = excluded.data_json
                    """,
                    (rid, 1 if r.get("enabled") else 0, int(r.get("nextRunAt") or 0), json.dumps(r)),
                )
            existing = [row[0] for row in cur.execute("SELECT id FROM routines").fetchall()]
            for old_id in existing:
                if old_id not in incoming_ids:
                    cur.execute("DELETE FROM routines WHERE id = ?", (old_id,))
            self._conn.commit()

    def search_history(self, raw_query: str, limit: int = 25) -> list[dict]:
        query = (raw_query or "").strip()
        if not query:
            return []
        safe_limit = max(1, min(100, int(limit or 25)))
        with self._lock:
            if self.fts_available:
                tokens = [re.sub(r'["\'*^()]', "", t).strip() for t in query.split()]
                tokens = [t for t in tokens if t]
                if tokens:
                    match_expr = " AND ".join(f'"{t}"*' for t in tokens)
                    try:
                        rows = self._conn.execute(
                            """
                            SELECT session_id, message_id, role, timestamp, session_title, content
                            FROM messages_fts
                            WHERE messages_fts MATCH ?
                            ORDER BY bm25(messages_fts), CAST(timestamp AS INTEGER) DESC
                            LIMIT ?
                            """,
                            (match_expr, safe_limit),
                        ).fetchall()
                        return [
                            {
                                "sessionId": r[0],
                                "messageId": r[1],
                                "role": r[2],
                                "timestamp": int(r[3] or 0),
                                "sessionTitle": r[4],
                                "snippet": _build_history_snippet(r[5], query),
                            }
                            for r in rows
                        ]
                    except Exception:
                        pass
            like_pat = f"%{query.lower()}%"
            rows = self._conn.execute(
                """
                SELECT session_id, message_id, role, timestamp, session_title, content
                FROM messages_index
                WHERE LOWER(content) LIKE ? OR LOWER(session_title) LIKE ?
                ORDER BY timestamp DESC
                LIMIT ?
                """,
                (like_pat, like_pat, safe_limit),
            ).fetchall()
            return [
                {
                    "sessionId": r[0],
                    "messageId": r[1],
                    "role": r[2],
                    "timestamp": int(r[3] or 0),
                    "sessionTitle": r[4],
                    "snippet": _build_history_snippet(r[5], query),
                }
                for r in rows
            ]

    def get_full_state(self) -> dict:
        return {
            "engine": "sqlite",
            "ftsEnabled": self.fts_available,
            "sessions": self.get_sessions(),
            "routines": self.get_routines(),
            "kv": self.get_all_kv(),
        }


_SQLITE_STORE: FoundrySqliteStore | None = None
_SQLITE_STORE_LOCK = threading.Lock()


def get_sqlite_store() -> FoundrySqliteStore:
    global _SQLITE_STORE
    with _SQLITE_STORE_LOCK:
        if _SQLITE_STORE is None:
            _SQLITE_STORE = FoundrySqliteStore(os.environ.get("FOUNDRY_DB_PATH"))
        return _SQLITE_STORE


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(
            req.full_url,
            code,
            "Upstream redirects are blocked on the Ollama proxy.",
            headers,
            fp,
        )


_OLLAMA_OPENER = urllib.request.build_opener(_NoRedirectHandler())

_SAFE_ENV_TEMPLATE_NAMES = {
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
}

_SENSITIVE_EXACT_FILENAMES = {
    ".env",
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".git-credentials",
    ".htpasswd",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "credentials.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
}

_SENSITIVE_FILE_EXTS = {
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".tfstate",
}


def is_sensitive_workspace_file(rel_path: str) -> bool:
    normalized = rel_path.replace("\\", "/").strip()
    if not normalized:
        return False
    base = normalized.split("/")[-1].lower()
    if not base or base in _SAFE_ENV_TEMPLATE_NAMES:
        return False
    if base in _SENSITIVE_EXACT_FILENAMES:
        return True
    if base.startswith(".env.") or base.endswith(".tfstate.backup"):
        return True
    if re.match(r"^service[-_]?account.*\.json$", base, re.IGNORECASE):
        return True
    suffix = Path(base).suffix.lower()
    if suffix in _SENSITIVE_FILE_EXTS:
        return True
    return False


_SENSITIVE_ENV_KEY_RE = re.compile(
    r"(?:^|_)(?:API_KEY|APIKEY|SECRET|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|AUTH_TOKEN|SESSION_TOKEN|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|DATABASE_URL|CONNECTION_STRING|SIGNING_KEY|WEBHOOK_SECRET|ENCRYPTION_KEY)$",
    re.IGNORECASE,
)

_SENSITIVE_ENV_PREFIXES = (
    "AWS_SECRET",
    "AWS_SESSION_TOKEN",
    "AWS_ACCESS_KEY",
    "OPENAI_",
    "ANTHROPIC_",
    "GEMINI_",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "STRIPE_",
    "TWILIO_",
    "SENDGRID_",
    "FOUNDRY_TOKEN",
)


def build_safe_subprocess_env(source_env: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ if source_env is None else source_env)
    safe: dict[str, str] = {}
    for key, value in env.items():
        upper = key.upper()
        if _SENSITIVE_ENV_KEY_RE.search(upper):
            continue
        if any(upper.startswith(prefix) for prefix in _SENSITIVE_ENV_PREFIXES):
            continue
        safe[key] = value
    return safe


_SENSITIVE_HOME_SUBDIRS = (
    ".ssh",
    ".gnupg",
    ".aws",
    ".kube",
    ".docker",
    ".azure",
    ".pki",
    ".config/gcloud",
    ".config/gh",
)
_SENSITIVE_POSIX_PREFIXES = (
    "/etc",
    "/private/etc",
    "/proc",
    "/sys",
    "/dev",
    "/boot",
    "/root",
    "/var/run",
    "/private/var/run",
)
_SENSITIVE_WIN_PREFIXES = (
    "c:/windows",
    "c:/program files",
    "c:/program files (x86)",
    "c:/programdata",
)


def is_sensitive_system_directory(raw_dir: str, home_dir: str | None = None) -> bool:
    norm = raw_dir.replace("\\", "/").rstrip("/") or "/"
    if norm == "/" or re.match(r"^[a-zA-Z]:$", norm):
        return True
    for prefix in _SENSITIVE_POSIX_PREFIXES:
        if norm == prefix or norm.startswith(f"{prefix}/"):
            return True
    lower = norm.lower()
    for prefix in _SENSITIVE_WIN_PREFIXES:
        if lower == prefix or lower.startswith(f"{prefix}/"):
            return True
    effective_home = home_dir if home_dir is not None else str(Path.home())
    if effective_home:
        norm_home = effective_home.replace("\\", "/").rstrip("/")
        ci = bool(re.match(r"^[a-zA-Z]:", norm_home)) or os.name == "nt"
        cand = lower if ci else norm
        for sub in _SENSITIVE_HOME_SUBDIRS:
            target = f"{norm_home}/{sub}"
            if ci:
                target = target.lower()
            if cand == target or cand.startswith(f"{target}/"):
                return True
    return False


def resolve_contained_path(root_dir: str, rel_path: str) -> Path | None:
    if is_unsafe_relative_path(rel_path):
        return None
    root = Path(os.path.realpath(root_dir))
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    target = (root / clean_rel).resolve()
    if target != root and root not in target.parents:
        return None
    return target


def resolve_safe_write_path(directory: str, rel_path: str) -> tuple[int, Path | None, str | None]:
    dir_name = (directory or "").strip()
    rel = (rel_path or "").strip()
    if not dir_name or not rel:
        return HTTPStatus.BAD_REQUEST, None, "directory and path are required."
    if is_unsafe_relative_path(rel):
        return HTTPStatus.FORBIDDEN, None, "Path escapes bound workspace directory."

    try:
        resolved_root = Path(os.path.realpath(dir_name))
    except OSError:
        return HTTPStatus.NOT_FOUND, None, "Directory not found."
    if not resolved_root.is_dir():
        return HTTPStatus.NOT_FOUND, None, "Directory not found."
    if is_sensitive_system_directory(str(resolved_root)):
        return HTTPStatus.FORBIDDEN, None, "Access to sensitive system or credential directories is blocked."

    clean_rel = rel.replace("\\", "/").lstrip("/")
    segments = [s for s in clean_rel.split("/") if s and s != "."]
    if not segments:
        return HTTPStatus.FORBIDDEN, None, "Cannot write to the workspace root."

    joined = Path(os.path.abspath(str(resolved_root / clean_rel)))
    if joined == resolved_root or resolved_root not in joined.parents:
        return HTTPStatus.FORBIDDEN, None, "Path escapes bound workspace directory."

    current = resolved_root
    for idx, seg in enumerate(segments):
        current = current / seg
        try:
            lst = current.lstat()
        except FileNotFoundError:
            break
        except OSError:
            return HTTPStatus.FORBIDDEN, None, "Path escapes bound workspace directory."

        import stat as stat_mod

        if stat_mod.S_ISLNK(lst.st_mode):
            try:
                real = Path(os.path.realpath(current))
            except OSError:
                return HTTPStatus.FORBIDDEN, None, "Path escapes bound workspace directory."
            if real == resolved_root or resolved_root not in real.parents:
                return HTTPStatus.FORBIDDEN, None, "Path escapes bound workspace directory."
            if idx == len(segments) - 1:
                return HTTPStatus.FORBIDDEN, None, "Cannot overwrite symbolic links."
        elif idx == len(segments) - 1 and stat_mod.S_ISDIR(lst.st_mode):
            return HTTPStatus.BAD_REQUEST, None, "Target path is a directory."

    return HTTPStatus.OK, joined, None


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
    if is_sensitive_system_directory(str(resolved_root)):
        return HTTPStatus.FORBIDDEN, {
            "ok": False,
            "error": "Access to sensitive system or credential directories is blocked.",
        }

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
    root = Path(os.path.realpath(root_dir))

    for current_dir, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [
            d for d in dirnames if d not in IGNORED_DIRS and not (Path(current_dir) / d).is_symlink()
        ]
        for fname in filenames:
            if len(files) >= max_files:
                return files
            fpath = Path(current_dir) / fname
            if fpath.is_symlink() or fpath.suffix.lower() in BINARY_EXTS:
                continue
            try:
                if fpath.stat().st_size > 512 * 1024:
                    continue
                rel = fpath.relative_to(root).as_posix()
                if is_sensitive_workspace_file(rel):
                    continue
                files[rel] = fpath.read_text(encoding="utf-8")
            except Exception:
                continue
    return files


WEB_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0"
WEB_API_USER_AGENT = "FoundryLocalStudio/1.0 (https://localhost; local coding assistant)"
WEB_MAX_BYTES = 1_500_000
WEB_MAX_REDIRECTS = 3


def is_blocked_ip_address(raw_ip: str) -> bool:
    ip_str = raw_ip.strip().strip("[]").split("%")[0]
    if not ip_str:
        return True
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return True
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
        or not addr.is_global
    )


def validate_public_fetch_url(
    raw_url: str,
    resolver=None,
) -> tuple[bool, str]:
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return False, "URL is required."
    try:
        parsed = urllib.parse.urlparse(trimmed)
    except Exception:
        return False, "Invalid URL format."
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False, "Only http:// and https:// URLs are allowed."
    if parsed.username or parsed.password:
        return False, "URLs with embedded credentials are not allowed."

    hostname = (parsed.hostname or "").strip().lower().strip("[]")
    if (
        not hostname
        or hostname == "localhost"
        or hostname.endswith(".localhost")
        or hostname.endswith(".local")
        or hostname.endswith(".internal")
        or hostname == "metadata.google.internal"
    ):
        return False, "Fetching local or internal network addresses is not allowed."

    try:
        ipaddress.ip_address(hostname)
        if is_blocked_ip_address(hostname):
            return False, "Fetching loopback, private, or link-local IP addresses is not allowed."
        return True, trimmed
    except ValueError:
        pass

    resolve_fn = resolver or (lambda h: [info[4][0] for info in socket.getaddrinfo(h, None)])
    try:
        addrs = resolve_fn(hostname)
    except Exception:
        return False, f"Could not resolve hostname: {hostname}"
    if not addrs:
        return False, f"Could not resolve hostname: {hostname}"
    for ip_str in addrs:
        if is_blocked_ip_address(str(ip_str)):
            return False, "Target hostname resolves to a private, loopback, or restricted IP address."
    return True, trimmed


def _strip_html_tags(raw: str) -> str:
    return re.sub(r"[ \t]+", " ", html_mod.unescape(re.sub(r"<[^>]+>", " ", raw))).strip()


def _resolve_safe_http_url(href: str, base_url: str | None = None) -> str | None:
    clean = html_mod.unescape(href or "").strip()
    if not clean or clean.startswith("#") or re.match(r"^(?:javascript|data|vbscript):", clean, flags=re.I):
        return None
    try:
        resolved = urllib.parse.urljoin(base_url, clean) if base_url else clean
        parsed = urllib.parse.urlparse(resolved)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return None
        return resolved
    except Exception:
        return None


WEB_IMAGE_MAX_BYTES = 5 * 1024 * 1024
SAFE_RASTER_IMAGE_MIMES = frozenset(
    {
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/gif",
        "image/webp",
        "image/avif",
        "image/bmp",
        "image/x-icon",
        "image/vnd.microsoft.icon",
    }
)


def normalize_safe_image_mime(raw_content_type: str | None) -> str | None:
    mime = (raw_content_type or "").lower().split(";")[0].strip()
    if mime not in SAFE_RASTER_IMAGE_MIMES:
        return None
    return "image/jpeg" if mime == "image/jpg" else mime


def _sanitize_markdown_alt(raw: str | None, fallback: str = "Web image") -> str:
    cleaned = html_mod.unescape(raw or "")
    cleaned = re.sub(r"[\r\n\t]+", " ", cleaned)
    cleaned = re.sub(r"[\[\]()]", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return (cleaned or fallback)[:140]


def _derive_image_title_from_url(raw_url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(raw_url)
        parts = [p for p in parsed.path.split("/") if p]
        segment = urllib.parse.unquote(parts[-1]) if parts else ""
        stem = re.sub(r"\.[a-z0-9]{2,5}$", "", segment, flags=re.I)
        stem = re.sub(r"[_+-]+", " ", stem).strip()
        if len(stem) >= 2:
            return _sanitize_markdown_alt(stem, parsed.hostname or "Web image")
        return parsed.hostname or "Web image"
    except Exception:
        return "Web image"


def _is_likely_unsafe_or_non_raster_image_url(url: str) -> bool:
    path_part = re.split(r"[?#]", url.lower(), maxsplit=1)[0]
    return bool(re.search(r"\.(?:svg|svgz|tif|tiff|pdf|ogg|ogv|webm|mp4|mp3|wav|ico)$", path_part, flags=re.I))


def _is_likely_decorative_or_tracking_image(
    url: str, width_attr: str | None = None, height_attr: str | None = None
) -> bool:
    if _is_likely_unsafe_or_non_raster_image_url(url):
        return True
    if re.search(
        r"(?:1x1|spacer|pixel|beacon|blank\.gif|transparent\.gif|doubleclick\.net|googlesyndication|facebook\.com/tr|analytics|tracking|gravatar\.com/avatar|emoji|twemoji|s\.w\.org/images/core/emoji)",
        url,
        flags=re.I,
    ):
        return True
    for dim in (width_attr, height_attr):
        if dim:
            m = re.match(r"^(\d+(?:\.\d+)?)(?:px)?$", dim.strip(), flags=re.I)
            if m and float(m.group(1)) < 48:
                return True
    return False


def _extract_attr_value(attrs: str, name: str) -> str | None:
    m = re.search(
        rf'(?:^|\s){re.escape(name)}\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s"\'=<>`]+))',
        attrs,
        flags=re.I,
    )
    if not m:
        return None
    val = m.group(1) if m.group(1) is not None else (m.group(2) if m.group(2) is not None else m.group(3))
    return html_mod.unescape(val or "").strip()


def _pick_url_from_srcset(srcset: str | None, source_url: str | None = None) -> str | None:
    if not srcset:
        return None
    candidates: list[tuple[float, str]] = []
    for part in srcset.split(","):
        tokens = part.strip().split()
        if not tokens:
            continue
        raw = tokens[0]
        descriptor = tokens[1] if len(tokens) > 1 else ""
        w_match = re.match(r"^(\d+)w$", descriptor, flags=re.I)
        d_match = re.match(r"^(\d+(?:\.\d+)?)x$", descriptor, flags=re.I)
        score = float(w_match.group(1)) if w_match else (float(d_match.group(1)) * 600.0 if d_match else 400.0)
        candidates.append((abs(score - 1000.0), raw))
    candidates.sort(key=lambda item: item[0])
    for _dist, raw in candidates:
        resolved = _resolve_safe_http_url(raw, source_url)
        if resolved and not _is_likely_unsafe_or_non_raster_image_url(resolved):
            return resolved
    return None


def _extract_best_img_src(attrs: str, source_url: str | None = None) -> str | None:
    for attr in ("data-src", "data-original", "data-lazy-src", "src"):
        val = _extract_attr_value(attrs, attr)
        if not val or re.match(r"^data:", val, flags=re.I):
            continue
        resolved = _resolve_safe_http_url(val, source_url)
        if resolved and not _is_likely_unsafe_or_non_raster_image_url(resolved):
            return resolved
    srcset = _extract_attr_value(attrs, "data-srcset") or _extract_attr_value(attrs, "srcset")
    return _pick_url_from_srcset(srcset, source_url)


def _extract_og_image(raw_html: str, source_url: str | None = None) -> dict[str, str] | None:
    for match in re.finditer(r"<meta\b([^>]+)>", raw_html, flags=re.I):
        attrs = match.group(1) or ""
        prop = (_extract_attr_value(attrs, "property") or _extract_attr_value(attrs, "name") or "").lower()
        if prop in ("og:image", "og:image:secure_url", "twitter:image"):
            content = _extract_attr_value(attrs, "content")
            if not content:
                continue
            resolved = _resolve_safe_http_url(content, source_url)
            if resolved and not _is_likely_decorative_or_tracking_image(resolved):
                return {"url": resolved, "alt": _derive_image_title_from_url(resolved)}
    return None


def _looks_like_html_or_svg_payload(data: bytes) -> bool:
    head = data[:512].decode("utf-8", errors="ignore").lstrip().lower()
    return head.startswith(("<svg", "<?xml", "<!doctype", "<html", "<script"))


def html_to_clean_markdown_with_images(
    raw_html: str, source_url: str | None = None
) -> tuple[str, str, list[dict[str, str]]]:
    title_match = re.search(r"<title[^>]*>([\s\S]*?)</title>", raw_html, flags=re.I)
    title = _strip_html_tags(title_match.group(1)) if title_match else ""
    og_image = _extract_og_image(raw_html, source_url)

    working = raw_html
    body_match = re.search(r"<body[^>]*>([\s\S]*?)</body>", raw_html, flags=re.I)
    if body_match:
        working = body_match.group(1)

    main_match = re.search(r"<(?:main|article)\b[^>]*>([\s\S]*?)</(?:main|article)>", working, flags=re.I)
    if main_match and len(_strip_html_tags(main_match.group(1))) >= 200:
        working = main_match.group(1)

    working = re.sub(r"<!--[\s\S]*?-->", "", working)
    working = re.sub(
        r"<(script|style|noscript|svg|iframe|canvas|template|nav|footer|aside)\b[^>]*>[\s\S]*?</\1>",
        "",
        working,
        flags=re.I,
    )

    code_blocks: list[str] = []

    def _stash_code(match: re.Match[str]) -> str:
        inner = match.group(1)
        lang_match = re.search(r'<code\b[^>]*class=["\'][^"\']*(?:language|lang)-([a-zA-Z0-9_+-]+)', inner, flags=re.I)
        lang = lang_match.group(1).lower() if lang_match else ""
        code_text = html_mod.unescape(re.sub(r"<[^>]+>", "", inner)).strip("\n")
        token = f"__FOUNDRY_CODE_BLOCK_{len(code_blocks)}__"
        code_blocks.append(f"```{lang}\n{code_text}\n```")
        return f"\n\n{token}\n\n"

    extracted_images: list[dict[str, str]] = []
    seen_img_urls: set[str] = set()
    image_blocks: list[str] = []

    def _stash_image(match: re.Match[str]) -> str:
        if len(extracted_images) >= 10:
            return ""
        attrs = match.group(1) or ""
        resolved = _extract_best_img_src(attrs, source_url)
        if not resolved:
            return ""
        width_attr = _extract_attr_value(attrs, "width")
        height_attr = _extract_attr_value(attrs, "height")
        if _is_likely_decorative_or_tracking_image(resolved, width_attr, height_attr):
            return ""
        dedupe_key = resolved.split("#", 1)[0]
        if dedupe_key in seen_img_urls:
            return ""
        seen_img_urls.add(dedupe_key)
        raw_alt = _extract_attr_value(attrs, "alt") or _extract_attr_value(attrs, "title") or ""
        alt = _sanitize_markdown_alt(raw_alt, _derive_image_title_from_url(resolved))
        extracted_images.append({"url": resolved, "alt": alt})
        token = f"__FOUNDRY_IMG_BLOCK_{len(image_blocks)}__"
        image_blocks.append(f"![{alt}]({resolved})")
        return f"\n\n{token}\n\n"

    def _replace_inline_code(match: re.Match[str]) -> str:
        txt = _strip_html_tags(match.group(1)).replace("`", "'")
        return f"`{txt}`" if txt else ""

    working = re.sub(r"<pre\b[^>]*>([\s\S]*?)</pre>", _stash_code, working, flags=re.I)
    working = re.sub(r"<img\b([^>]*?)/?>", _stash_image, working, flags=re.I)
    working = re.sub(r"<code\b[^>]*>([\s\S]*?)</code>", _replace_inline_code, working, flags=re.I)

    for level in range(1, 7):
        hashes = "#" * level
        working = re.sub(
            rf"<h{level}\b[^>]*>([\s\S]*?)</h{level}>",
            lambda m, h=hashes: f"\n\n{h} {_strip_html_tags(m.group(1))}\n\n" if _strip_html_tags(m.group(1)) else "",
            working,
            flags=re.I,
        )

    def _replace_link(match: re.Match[str]) -> str:
        inner = match.group(2)
        img_tokens = re.findall(r"__FOUNDRY_IMG_BLOCK_\d+__", inner)
        label = _strip_html_tags(re.sub(r"__FOUNDRY_IMG_BLOCK_\d+__", "", inner))
        joined_imgs = "\n\n".join(img_tokens)
        img_part = f"\n\n{joined_imgs}\n\n" if img_tokens else ""
        if not label:
            return img_part
        resolved = _resolve_safe_http_url(match.group(1), source_url)
        return f"{img_part}[{label}]({resolved})" if resolved else f"{img_part}{label}"

    working = re.sub(r'<a\b[^>]*href=["\']([^"\']+)["\'][^>]*>([\s\S]*?)</a>', _replace_link, working, flags=re.I)
    working = re.sub(
        r"<blockquote\b[^>]*>([\s\S]*?)</blockquote>",
        lambda m: f"\n\n> {_strip_html_tags(m.group(1))}\n\n" if _strip_html_tags(m.group(1)) else "",
        working,
        flags=re.I,
    )
    working = re.sub(
        r"<li\b[^>]*>([\s\S]*?)</li>",
        lambda m: f"\n- {_strip_html_tags(m.group(1))}" if _strip_html_tags(m.group(1)) else "",
        working,
        flags=re.I,
    )
    working = re.sub(r"<tr\b[^>]*>", "\n", working, flags=re.I)
    working = re.sub(
        r"<(?:td|th)\b[^>]*>([\s\S]*?)</(?:td|th)>",
        lambda m: f" {_strip_html_tags(m.group(1))} |" if _strip_html_tags(m.group(1)) else "",
        working,
        flags=re.I,
    )
    working = re.sub(r"<hr\b[^>]*/?>", "\n\n---\n\n", working, flags=re.I)
    working = re.sub(r"<br\b[^>]*/?>", "\n", working, flags=re.I)
    working = re.sub(r"</(?:p|div|section|header|ul|ol|table|dl|dt|dd|figure|figcaption)>", "\n\n", working, flags=re.I)
    working = re.sub(r"<[^>]+>", "", working)
    working = html_mod.unescape(working).replace("\r\n", "\n")

    lines = [re.sub(r"[ \t]+", " ", line).rstrip() for line in working.split("\n")]
    working = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()

    for idx, block in enumerate(code_blocks):
        working = working.replace(f"__FOUNDRY_CODE_BLOCK_{idx}__", block)
    for idx, img_md in enumerate(image_blocks):
        working = working.replace(f"__FOUNDRY_IMG_BLOCK_{idx}__", img_md)

    if not extracted_images and og_image:
        extracted_images.append(
            {
                "url": og_image["url"],
                "alt": _sanitize_markdown_alt(title or og_image["alt"], "Page preview image"),
            }
        )

    final_md = f"# {title}\n\n{working}" if title and not working.startswith("#") else working
    return title, re.sub(r"\n{3,}", "\n\n", final_md).strip(), extracted_images


def html_to_clean_markdown(raw_html: str, source_url: str | None = None) -> tuple[str, str]:
    title, markdown, _images = html_to_clean_markdown_with_images(raw_html, source_url)
    return title, markdown


_SSL_CONTEXT_LOCK = threading.Lock()
_CACHED_SSL_CONTEXT: ssl.SSLContext | None = None


def _get_public_ssl_context() -> ssl.SSLContext:
    """Builds a hardened TLS context with OS root store support (including Windows cert stores and certifi if present)."""
    global _CACHED_SSL_CONTEXT
    if _CACHED_SSL_CONTEXT is not None:
        return _CACHED_SSL_CONTEXT
    with _SSL_CONTEXT_LOCK:
        if _CACHED_SSL_CONTEXT is not None:
            return _CACHED_SSL_CONTEXT
        ctx = ssl.create_default_context()
        try:
            ctx.load_default_certs(ssl.Purpose.SERVER_AUTH)
        except Exception:
            pass
        # On Windows, explicitly pull ROOT & CA certificate stores so corporate/updated roots work reliably.
        if sys.platform == "win32" and hasattr(ssl, "enum_certificates"):
            for store_name in ("ROOT", "CA"):
                try:
                    der_blobs = [
                        cert_bytes
                        for cert_bytes, encoding, trust in ssl.enum_certificates(store_name)
                        if encoding == "x509_asn" and (trust is True or "1.3.6.1.5.5.7.3.1" in trust)
                    ]
                    if der_blobs:
                        pem_bundle = "\n".join(ssl.DER_cert_to_PEM_cert(b) for b in der_blobs)
                        ctx.load_verify_locations(cadata=pem_bundle)
                except Exception:
                    pass
        # Optional certifi CA bundle if installed in the user's Python environment.
        try:
            import certifi  # type: ignore[import-not-found]
            ca_file = certifi.where()
            if ca_file and os.path.isfile(ca_file):
                ctx.load_verify_locations(cafile=ca_file)
        except Exception:
            pass
        for env_var in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
            env_ca = os.environ.get(env_var, "").strip()
            if env_ca and os.path.isfile(env_ca):
                try:
                    ctx.load_verify_locations(cafile=env_ca)
                except Exception:
                    pass
        _CACHED_SSL_CONTEXT = ctx
        return ctx


def _format_tls_or_network_error(err: Exception, fallback: str = "Network request failed.") -> tuple[str, bool, bool]:
    """Returns (clean_message, is_tls_error, is_retryable)."""
    inner = getattr(err, "reason", None)
    text = f"{inner or ''} {err}".strip()
    is_ssl = isinstance(err, ssl.SSLError) or isinstance(inner, ssl.SSLError) or bool(
        re.search(r"certificate|ssl:|tls|x509|verify failed", text, re.I)
    )
    is_transient_eof = isinstance(err, (ssl.SSLEOFError, ConnectionResetError, TimeoutError, socket.timeout)) or isinstance(
        inner, (ssl.SSLEOFError, ConnectionResetError, TimeoutError, socket.timeout)
    ) or bool(re.search(r"unexpected eof|eof occurred|timed out|connection reset", text, re.I))
    if is_ssl:
        short_reason = re.sub(r"\s*\(_ssl\.c:\d+\)", "", str(inner or err)).strip()
        if len(short_reason) > 160:
            short_reason = short_reason[:157] + "..."
        return (
            f"TLS/SSL certificate error ({short_reason}). Verify system root certificates or set SSL_CERT_FILE.",
            True,
            is_transient_eof,
        )
    if isinstance(err, (TimeoutError, socket.timeout)) or isinstance(inner, (TimeoutError, socket.timeout)):
        return ("Request timed out.", False, True)
    clean = str(inner or err).strip()
    return (clean or fallback, False, is_transient_eof)


def _open_public_request(req: urllib.request.Request, timeout: float, opener: urllib.request.OpenerDirector | None = None):
    """Opens a public HTTPS/HTTP request with the hardened SSL context and 1 retry on transient TLS/socket resets."""
    ctx = _get_public_ssl_context()
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            if opener is not None:
                return opener.open(req, timeout=timeout)
            return urllib.request.urlopen(req, timeout=timeout, context=ctx)
        except urllib.error.HTTPError:
            raise
        except Exception as err:
            last_err = err
            _msg, _is_tls, retryable = _format_tls_or_network_error(err)
            if attempt == 0 and retryable:
                continue
            raise
    assert last_err is not None
    raise last_err


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_public_url_as_markdown(raw_url: str, max_chars: int = 14000) -> dict:
    limit = max(500, min(30000, int(max_chars or 14000)))
    current_url = (raw_url or "").strip()
    opener = urllib.request.build_opener(
        _NoRedirectHandler(),
        urllib.request.HTTPSHandler(context=_get_public_ssl_context()),
    )

    for _ in range(WEB_MAX_REDIRECTS + 1):
        ok, validated_or_err = validate_public_fetch_url(current_url)
        if not ok:
            return {"ok": False, "url": raw_url, "error": validated_or_err}

        req = urllib.request.Request(
            validated_or_err,
            headers={
                "User-Agent": WEB_USER_AGENT,
                "Accept": "text/html, text/markdown, text/plain, application/json;q=0.9, */*;q=0.5",
            },
            method="GET",
        )
        try:
            with _open_public_request(req, timeout=10.0, opener=opener) as res:
                content_type = (res.headers.get("Content-Type") or "text/plain").lower()
                mime_type = content_type.split(";")[0].strip()

                safe_img_mime = normalize_safe_image_mime(mime_type)
                if safe_img_mime:
                    img_title = _derive_image_title_from_url(validated_or_err)
                    return {
                        "ok": True,
                        "url": raw_url,
                        "finalUrl": validated_or_err,
                        "title": img_title,
                        "contentType": safe_img_mime,
                        "isImage": True,
                        "markdown": f"![{img_title}]({validated_or_err})\n\nDirect web image ({safe_img_mime}).",
                        "images": [{"url": validated_or_err, "alt": img_title}],
                        "truncated": False,
                    }

                if re.match(r"^(?:image|audio|video|font)/", mime_type) or re.match(
                    r"^application/(?:octet-stream|pdf|zip|gzip|x-tar|wasm|vnd\.)", mime_type
                ):
                    return {
                        "ok": False,
                        "url": raw_url,
                        "finalUrl": validated_or_err,
                        "error": f"Unsupported binary content type ({mime_type}). Only HTML, Markdown, JSON, plain text, and raster image URLs can be fetched.",
                    }
                raw_bytes = res.read(WEB_MAX_BYTES + 1)
                body_truncated = len(raw_bytes) > WEB_MAX_BYTES
                text = raw_bytes[:WEB_MAX_BYTES].decode("utf-8", errors="replace")
                title = ""
                extracted_images: list[dict[str, str]] = []
                if "text/html" in content_type or "application/xhtml" in content_type:
                    title, markdown, extracted_images = html_to_clean_markdown_with_images(text, validated_or_err)
                elif "application/json" in content_type:
                    try:
                        markdown = f"```json\n{json.dumps(json.loads(text), indent=2)}\n```"
                    except Exception:
                        markdown = text.strip()
                else:
                    markdown = text.strip()

                char_truncated = len(markdown) > limit
                clipped = f"{markdown[:limit]}\n\n...[truncated at {limit} chars]" if char_truncated else markdown
                host = urllib.parse.urlparse(validated_or_err).hostname or validated_or_err
                result_payload: dict[str, object] = {
                    "ok": True,
                    "url": raw_url,
                    "finalUrl": validated_or_err,
                    "title": title or host,
                    "contentType": content_type.split(";")[0].strip(),
                    "markdown": clipped,
                    "truncated": body_truncated or char_truncated,
                }
                if extracted_images:
                    result_payload["images"] = extracted_images
                return result_payload
        except urllib.error.HTTPError as err:
            if 300 <= err.code < 400:
                location = err.headers.get("Location")
                if not location:
                    return {"ok": False, "url": raw_url, "error": f"Redirect ({err.code}) missing Location header."}
                current_url = urllib.parse.urljoin(validated_or_err, location)
                continue
            return {
                "ok": False,
                "url": raw_url,
                "finalUrl": validated_or_err,
                "error": f"Remote server returned HTTP {err.code}.",
            }
        except Exception as err:
            clean_msg, _is_tls, _retryable = _format_tls_or_network_error(err, "Failed to fetch URL.")
            return {"ok": False, "url": raw_url, "error": clean_msg}

    return {"ok": False, "url": raw_url, "error": "Too many redirects."}


def _extract_ddg_target_url(raw_href: str) -> str | None:
    clean = html_mod.unescape(raw_href or "").strip()
    if not clean:
        return None
    normalized = f"https:{clean}" if clean.startswith("//") else clean
    joined = urllib.parse.urljoin("https://duckduckgo.com", normalized)
    parsed = urllib.parse.urlparse(joined)
    qs = urllib.parse.parse_qs(parsed.query)
    target = urllib.parse.unquote(qs["uddg"][0]) if "uddg" in qs and qs["uddg"] else joined
    final_parsed = urllib.parse.urlparse(target)
    if final_parsed.scheme not in ("http", "https") or not final_parsed.netloc:
        return None
    if (final_parsed.hostname or "").endswith("duckduckgo.com") and final_parsed.path.startswith("/y.js"):
        return None
    return target


def _extract_anchor_matches_by_class(raw_html: str, class_needle: str) -> list[tuple[str, str, int]]:
    out: list[tuple[str, str, int]] = []
    for m in re.finditer(r"<a\b([^>]*)>([\s\S]*?)</a>", raw_html, flags=re.I):
        attrs = m.group(1)
        class_m = re.search(r'\bclass=["\']([^"\']*)["\']', attrs, flags=re.I)
        if not class_m or class_needle not in class_m.group(1):
            continue
        href_m = re.search(r'\bhref=["\']([^"\']+)["\']', attrs, flags=re.I)
        if not href_m:
            continue
        out.append((href_m.group(1), _strip_html_tags(m.group(2)), m.start()))
    return out


def parse_duckduckgo_html_results(raw_html: str, max_results: int = 6) -> list[dict]:
    results: list[dict] = []
    seen: set[str] = set()

    matches = _extract_anchor_matches_by_class(raw_html, "result__a")
    for idx, (href, title, start_pos) in enumerate(matches):
        if len(results) >= max_results:
            break
        next_pos = matches[idx + 1][2] if idx + 1 < len(matches) else len(raw_html)
        block = raw_html[start_pos : min(next_pos, start_pos + 2500)]
        snip_m = re.search(
            r'<(?:a|div|span)\b[^>]*class=["\'][^"\']*result__snippet[^"\']*["\'][^>]*>([\s\S]*?)</(?:a|div|span)>',
            block,
            flags=re.I,
        )
        url = _extract_ddg_target_url(href)
        if not url or not title or url in seen:
            continue
        seen.add(url)
        results.append({"title": title, "url": url, "snippet": _strip_html_tags(snip_m.group(1)) if snip_m else ""})

    if not results:
        lite_matches = _extract_anchor_matches_by_class(raw_html, "result-link")
        for idx, (href, title, start_pos) in enumerate(lite_matches):
            if len(results) >= max_results:
                break
            next_pos = lite_matches[idx + 1][2] if idx + 1 < len(lite_matches) else len(raw_html)
            block = raw_html[start_pos : min(next_pos, start_pos + 2000)]
            snip_m = re.search(
                r'<td\b[^>]*class=["\'][^"\']*result-snippet[^"\']*["\'][^>]*>([\s\S]*?)</td>',
                block,
                flags=re.I,
            )
            url = _extract_ddg_target_url(href)
            if not url or not title or url in seen:
                continue
            seen.add(url)
            results.append({"title": title, "url": url, "snippet": _strip_html_tags(snip_m.group(1)) if snip_m else ""})

    return results


def _normalize_url_for_dedup(raw_url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(raw_url)
        pathname = parsed.path.rstrip("/") if len(parsed.path) > 1 else parsed.path
        host = (parsed.hostname or "").lower()
        port = f":{parsed.port}" if parsed.port else ""
        query = f"?{parsed.query}" if parsed.query else ""
        return f"{parsed.scheme}://{host}{port}{pathname}{query}"
    except Exception:
        return raw_url


def interleave_search_results(buckets: list[tuple[str, list[dict]]], limit: int) -> tuple[list[dict], list[str]]:
    results: list[dict] = []
    seen: set[str] = set()
    used_providers: list[str] = []
    cursors = [0 for _ in buckets]

    progressed = True
    while len(results) < limit and progressed:
        progressed = False
        for idx, (provider, items) in enumerate(buckets):
            if len(results) >= limit:
                break
            while cursors[idx] < len(items):
                cand = items[cursors[idx]]
                cursors[idx] += 1
                safe_url = _resolve_safe_http_url(str(cand.get("url") or ""))
                title = str(cand.get("title") or "").strip()
                if not safe_url or not title:
                    continue
                key = _normalize_url_for_dedup(safe_url)
                if key in seen:
                    continue
                seen.add(key)
                if provider not in used_providers:
                    used_providers.append(provider)
                results.append(
                    {
                        "title": title,
                        "url": safe_url,
                        "snippet": str(cand.get("snippet") or "").strip(),
                    }
                )
                progressed = True
                break

    return results, used_providers


def _fetch_api_json(url: str, timeout: float = 5.5) -> tuple[bool, object]:
    try:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": WEB_API_USER_AGENT,
                "Accept": "application/json",
            },
        )
        with _open_public_request(req, timeout=timeout) as res:
            if res.status != 200:
                return False, None
            raw = res.read(WEB_MAX_BYTES)
            encoding = (res.headers.get("Content-Encoding") or "").lower()
            if encoding == "gzip" or raw[:2] == b"\x1f\x8b":
                raw = gzip.decompress(raw)
            return True, json.loads(raw.decode("utf-8", errors="replace"))
    except Exception:
        return False, None


def _search_ddg_instant(encoded: str, query: str, limit: int) -> tuple[str, bool, list[dict]]:
    ok, data = _fetch_api_json(
        f"https://api.duckduckgo.com/?q={encoded}&format=json&no_html=1&skip_disambig=1"
    )
    if not ok or not isinstance(data, dict):
        return ("duckduckgo-instant", False, [])
    results: list[dict] = []
    if data.get("AbstractText") and data.get("AbstractURL"):
        safe = _resolve_safe_http_url(str(data["AbstractURL"]))
        if safe:
            results.append(
                {
                    "title": _strip_html_tags(str(data.get("Heading") or query)),
                    "url": safe,
                    "snippet": _strip_html_tags(str(data["AbstractText"])),
                }
            )
    flat_topics: list[dict] = []
    for topic in data.get("RelatedTopics") or []:
        if isinstance(topic, dict) and isinstance(topic.get("Topics"), list):
            flat_topics.extend(t for t in topic["Topics"] if isinstance(t, dict))
        elif isinstance(topic, dict):
            flat_topics.append(topic)
    for topic in flat_topics:
        if len(results) >= limit:
            break
        if topic.get("FirstURL") and topic.get("Text"):
            safe = _resolve_safe_http_url(str(topic["FirstURL"]))
            if safe:
                text = _strip_html_tags(str(topic["Text"]))
                results.append(
                    {
                        "title": text.split(" - ")[0][:90],
                        "url": safe,
                        "snippet": text,
                    }
                )
    return ("duckduckgo-instant", True, results)


_SEARCH_STOPWORDS = {
    "the", "and", "for", "with", "from", "that", "this", "what", "when", "where",
    "which", "who", "why", "how", "are", "was", "were", "has", "have", "had",
    "can", "could", "would", "should", "into", "onto", "about", "after", "before",
    "latest", "current", "best", "new", "top", "version", "guide", "tutorial",
}


def _extract_meaningful_query_terms(query: str) -> list[str]:
    return [
        t for t in re.split(r"[^a-z0-9+#.-]+", query.lower())
        if len(t) >= 3 and t not in _SEARCH_STOPWORDS
    ]


def _search_mdn_docs(encoded: str, raw_query: str, limit: int) -> tuple[str, bool, list[dict]]:
    size = min(limit, 4)
    ok, data = _fetch_api_json(f"https://developer.mozilla.org/api/v1/search?q={encoded}&size={size}")
    if not ok or not isinstance(data, dict):
        return ("mdn", False, [])
    meaningful_terms = _extract_meaningful_query_terms(raw_query)
    results: list[dict] = []
    for doc in data.get("documents") or []:
        if len(results) >= size or not isinstance(doc, dict):
            continue
        title = str(doc.get("title") or "").strip()
        mdn_url = str(doc.get("mdn_url") or "").strip()
        if not title or not mdn_url:
            continue
        safe = _resolve_safe_http_url(mdn_url, "https://developer.mozilla.org")
        if not safe:
            continue
        clean_title = _strip_html_tags(title)
        clean_summary = _strip_html_tags(str(doc.get("summary") or ""))
        if meaningful_terms:
            haystack = f"{clean_title} {mdn_url} {clean_summary}".lower()
            matched = sum(1 for term in meaningful_terms if term in haystack)
            required = 2 if len(meaningful_terms) >= 3 else 1
            if matched < required:
                continue
        results.append(
            {
                "title": f"{clean_title} — MDN Web Docs",
                "url": safe,
                "snippet": clean_summary,
            }
        )
    return ("mdn", True, results)


def _search_stackoverflow(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    page_size = min(limit, 5)
    ok, data = _fetch_api_json(
        f"https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=relevance&q={encoded}&site=stackoverflow&pagesize={page_size}"
    )
    if not ok or not isinstance(data, dict):
        return ("stackoverflow", False, [])
    results: list[dict] = []
    for item in data.get("items") or []:
        if len(results) >= page_size or not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        link = str(item.get("link") or "").strip()
        if not link:
            if item.get("item_type") == "answer" and item.get("answer_id"):
                link = f"https://stackoverflow.com/a/{item['answer_id']}"
            elif item.get("question_id"):
                link = f"https://stackoverflow.com/questions/{item['question_id']}"
        safe = _resolve_safe_http_url(link)
        if not safe:
            continue
        meta = ["Stack Overflow"]
        if item.get("is_answered"):
            meta.append("Answered")
        if isinstance(item.get("score"), int):
            meta.append(f"{item['score']} votes")
        if isinstance(item.get("answer_count"), int):
            cnt = item["answer_count"]
            meta.append(f"{cnt} {'answer' if cnt == 1 else 'answers'}")
        tags = item.get("tags")
        if isinstance(tags, list) and tags:
            meta.append("Tags: " + ", ".join(str(t) for t in tags[:4]))
        raw_excerpt = str(item.get("excerpt") or "")
        clean_excerpt = re.sub(r"\s+", " ", html_mod.unescape(_strip_html_tags(raw_excerpt))).strip()[:260]
        snippet = f"{clean_excerpt} ({' · '.join(meta)})" if clean_excerpt else " · ".join(meta)
        results.append(
            {
                "title": html_mod.unescape(_strip_html_tags(title)),
                "url": safe,
                "snippet": snippet,
            }
        )
    return ("stackoverflow", True, results)


def _search_wikipedia_full_text(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    sr_limit = min(limit, 5)
    ok, data = _fetch_api_json(
        f"https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={encoded}&srlimit={sr_limit}&utf8=1&format=json"
    )
    if not ok or data is None:
        return ("wikipedia", False, [])
    results: list[dict] = []
    if isinstance(data, list) and len(data) >= 4:
        for title, desc, link in zip(data[1], data[2], data[3]):
            if len(results) >= sr_limit:
                break
            safe = _resolve_safe_http_url(str(link))
            if safe and title:
                results.append(
                    {
                        "title": _strip_html_tags(str(title)),
                        "url": safe,
                        "snippet": _strip_html_tags(str(desc) or f"Wikipedia article for {title}"),
                    }
                )
    elif isinstance(data, dict):
        entries = (data.get("query") or {}).get("search") or []
        for entry in entries:
            if len(results) >= sr_limit or not isinstance(entry, dict):
                continue
            title = str(entry.get("title") or "").strip()
            if not title:
                continue
            slug = urllib.parse.quote(title.replace(" ", "_"))
            safe = _resolve_safe_http_url(f"https://en.wikipedia.org/wiki/{slug}")
            if not safe:
                continue
            results.append(
                {
                    "title": _strip_html_tags(title),
                    "url": safe,
                    "snippet": _strip_html_tags(str(entry.get("snippet") or f"Wikipedia article for {title}")),
                }
            )
    return ("wikipedia", True, results)


def _search_hackernews(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    hits_per_page = min(limit, 5)
    ok, data = _fetch_api_json(
        f"https://hn.algolia.com/api/v1/search?query={encoded}&tags=story&hitsPerPage={hits_per_page}"
    )
    if not ok or not isinstance(data, dict):
        return ("hackernews", False, [])
    results: list[dict] = []
    for hit in data.get("hits") or []:
        if len(results) >= hits_per_page or not isinstance(hit, dict):
            continue
        title = str(hit.get("title") or "").strip()
        if not title:
            continue
        obj_id = hit.get("objectID")
        fallback_url = f"https://news.ycombinator.com/item?id={urllib.parse.quote(str(obj_id))}" if obj_id else ""
        safe = _resolve_safe_http_url(str(hit.get("url") or fallback_url))
        if not safe:
            continue
        meta = ["Hacker News"]
        if isinstance(hit.get("points"), int):
            meta.append(f"{hit['points']} points")
        if isinstance(hit.get("num_comments"), int):
            meta.append(f"{hit['num_comments']} comments")
        excerpt = _strip_html_tags(str(hit.get("story_text") or ""))[:180]
        results.append(
            {
                "title": _strip_html_tags(title),
                "url": safe,
                "snippet": f"{excerpt} ({' · '.join(meta)})" if excerpt else " · ".join(meta),
            }
        )
    return ("hackernews", True, results)


_DDG_RECENCY_MAP = {"day": "d", "week": "w", "month": "m", "year": "y"}
_GNEWS_WHEN_MAP = {"day": "1d", "week": "7d", "month": "30d", "year": "1y"}


def is_news_like_query(query: str) -> bool:
    return bool(
        re.search(
            r"\b(news|headlines|breaking|current events|world news|top stories|today'?s news|latest news|what happened|happening today|recent news)\b",
            query,
            flags=re.I,
        )
    )


def _is_generic_news_query(query: str) -> bool:
    cleaned = re.sub(
        r"\b(the|today|today's|latest|current|breaking|top|recent|world|global|international|daily|summary|headlines|news|stories|updates|what|is|are|in|of|for|search|find|give|me)\b",
        " ",
        query.lower(),
    )
    cleaned = re.sub(r"[^a-z0-9]+", " ", cleaned).strip()
    return len(cleaned) == 0


def parse_google_news_rss(raw_xml: str, max_results: int = 6) -> list[dict]:
    parsed_items: list[tuple[float, dict]] = []
    try:
        root = ET.fromstring(raw_xml)
        for item in root.findall(".//item"):
            title = _strip_html_tags(item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub_date = (item.findtext("pubDate") or "").strip()
            source_el = item.find("source")
            source = _strip_html_tags(source_el.text or "").strip() if source_el is not None and source_el.text else ""
            safe = _resolve_safe_http_url(link)
            if not title or not safe:
                continue
            ts = 0.0
            if pub_date:
                try:
                    ts = parsedate_to_datetime(pub_date).timestamp()
                except Exception:
                    ts = 0.0
            meta = []
            if pub_date:
                meta.append(f"Published: {pub_date}")
            if source:
                meta.append(f"Source: {source}")
            parsed_items.append(
                (
                    ts,
                    {
                        "title": title,
                        "url": safe,
                        "snippet": " · ".join(meta) or "Google News headline",
                    },
                )
            )
    except Exception:
        return []

    parsed_items.sort(key=lambda pair: pair[0], reverse=True)
    seen: set[str] = set()
    out: list[dict] = []
    for _ts, entry in parsed_items:
        if len(out) >= max_results:
            break
        key = _normalize_url_for_dedup(entry["url"])
        if key in seen:
            continue
        seen.add(key)
        out.append(entry)
    return out


def _search_google_news_rss(query: str, limit: int, recency: str | None) -> tuple[str, bool, list[dict]]:
    is_generic = _is_generic_news_query(query)
    is_world = bool(re.search(r"\b(world|global|international|geopolitics)\b", query, flags=re.I))
    when_window = _GNEWS_WHEN_MAP.get(recency or "week", "7d")
    if is_generic:
        url = (
            "https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en"
            if is_world
            else "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en"
        )
    else:
        url = (
            "https://news.google.com/rss/search?q="
            + urllib.parse.quote_plus(f"{query} when:{when_window}")
            + "&hl=en-US&gl=US&ceid=US:en"
        )
    try:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": WEB_USER_AGENT,
                "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
            },
        )
        with _open_public_request(req, timeout=6.5) as res:
            if res.status != 200:
                return ("google-news", False, [])
            raw_xml = res.read(WEB_MAX_BYTES).decode("utf-8", errors="replace")
            return ("google-news", True, parse_google_news_rss(raw_xml, limit))
    except Exception:
        return ("google-news", False, [])


def _search_ddg_html(encoded: str, limit: int, recency: str | None) -> tuple[str, list[dict], str | None] | None:
    df_code = _DDG_RECENCY_MAP.get(recency or "")
    df_param = f"&df={df_code}" if df_code else ""
    ddg_challenged = False
    last_tls_error: str | None = None
    for provider, url, timeout in (
        ("duckduckgo-html", f"https://html.duckduckgo.com/html/?q={encoded}{df_param}", 6.5),
        ("duckduckgo-lite", f"https://lite.duckduckgo.com/lite/?q={encoded}{df_param}", 4.5),
    ):
        if ddg_challenged:
            break
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": WEB_USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                },
            )
            with _open_public_request(req, timeout=timeout) as res:
                if res.status == 202:
                    ddg_challenged = True
                    break
                if res.status == 200:
                    raw_html = res.read(WEB_MAX_BYTES).decode("utf-8", errors="replace")
                    parsed = parse_duckduckgo_html_results(raw_html, limit)
                    if parsed:
                        return (provider, parsed, None)
        except Exception as err:
            msg, is_tls, _retry = _format_tls_or_network_error(err)
            if is_tls:
                last_tls_error = msg
            continue
    return ("duckduckgo-html", [], last_tls_error) if last_tls_error else None


def search_web_free(
    raw_query: str,
    max_results: int = 6,
    topic: str | None = None,
    recency: str | None = None,
) -> dict:
    query = (raw_query or "").strip()
    limit = max(1, min(10, int(max_results or 6)))
    if not query:
        return {"ok": False, "query": "", "results": [], "error": "Search query is required."}

    encoded = urllib.parse.quote_plus(query)
    news_mode = topic == "news" or is_news_like_query(query)
    effective_recency = recency if recency in _DDG_RECENCY_MAP else ("week" if news_mode else None)
    tls_error_msg: str | None = None

    if news_mode:
        with ThreadPoolExecutor(max_workers=2) as executor:
            news_future = executor.submit(_search_google_news_rss, query, limit, effective_recency)
            ddg_future = executor.submit(_search_ddg_html, encoded, min(limit, 4), effective_recency)
            news_name, _news_ok, news_items = news_future.result()
            ddg_match = ddg_future.result()
        if ddg_match and ddg_match[2]:
            tls_error_msg = ddg_match[2]
        news_buckets: list[tuple[str, list[dict]]] = [(news_name, news_items)]
        if ddg_match and ddg_match[1]:
            news_buckets.append((ddg_match[0], ddg_match[1]))
        results, providers = interleave_search_results(news_buckets, limit)
        if results:
            return {"ok": True, "query": query, "provider": "+".join(providers), "results": results}

    ddg_result = _search_ddg_html(encoded, limit, effective_recency)
    if ddg_result and ddg_result[2]:
        tls_error_msg = ddg_result[2]
    if ddg_result and ddg_result[1]:
        return {"ok": True, "query": query, "provider": ddg_result[0], "results": ddg_result[1]}

    # Parallel aggregation across verified free zero-key official JSON APIs
    with ThreadPoolExecutor(max_workers=5) as executor:
        futures = [
            executor.submit(_search_ddg_instant, encoded, query, limit),
            executor.submit(_search_stackoverflow, encoded, limit),
            executor.submit(_search_wikipedia_full_text, encoded, limit),
            executor.submit(_search_hackernews, encoded, limit),
            executor.submit(_search_mdn_docs, encoded, query, limit),
        ]
        bucket_outcomes = [f.result() for f in futures]

    any_provider_succeeded = any(ok for _name, ok, _items in bucket_outcomes)
    results, providers = interleave_search_results(
        [(name, items) for name, _ok, items in bucket_outcomes],
        limit,
    )

    if results:
        return {"ok": True, "query": query, "provider": "+".join(providers), "results": results}
    if any_provider_succeeded:
        return {"ok": True, "query": query, "provider": "multi-search", "results": []}
    return {
        "ok": False,
        "query": query,
        "results": [],
        "error": tls_error_msg or "Search providers are unreachable offline or temporarily unavailable.",
    }


def fetch_public_web_image(raw_url: str, max_bytes: int = WEB_IMAGE_MAX_BYTES) -> dict:
    limit = max(64 * 1024, min(WEB_IMAGE_MAX_BYTES, int(max_bytes or WEB_IMAGE_MAX_BYTES)))
    current_url = (raw_url or "").strip()
    opener = urllib.request.build_opener(
        _NoRedirectHandler(),
        urllib.request.HTTPSHandler(context=_get_public_ssl_context()),
    )

    for _ in range(WEB_MAX_REDIRECTS + 1):
        ok, validated_or_err = validate_public_fetch_url(current_url)
        if not ok:
            return {"ok": False, "status": 400, "error": validated_or_err}

        parsed_host = (urllib.parse.urlparse(validated_or_err).hostname or "").lower()
        use_api_ua = parsed_host.endswith("wikimedia.org") or parsed_host.endswith("wikipedia.org")
        req_headers = {
            "User-Agent": WEB_API_USER_AGENT if use_api_ua else WEB_USER_AGENT,
            "Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
        }
        req = urllib.request.Request(
            validated_or_err,
            headers=req_headers,
            method="GET",
        )
        try:
            with opener.open(req, timeout=10.0) as res:
                ct_header = res.headers.get("Content-Type") or ""
                safe_mime = normalize_safe_image_mime(ct_header)
                if not safe_mime:
                    reported = ct_header.split(";")[0].strip() or "unknown"
                    return {
                        "ok": False,
                        "status": 415,
                        "error": f"Unsupported or unsafe image type ({reported}). Only raster images are allowed.",
                    }
                cl_raw = res.headers.get("Content-Length")
                if cl_raw and cl_raw.isdigit() and int(cl_raw) > limit:
                    return {"ok": False, "status": 413, "error": f"Image exceeds maximum size of {round(limit / (1024 * 1024))} MB."}

                data = res.read(limit + 1)
                if len(data) > limit:
                    return {"ok": False, "status": 413, "error": f"Image exceeds maximum size of {round(limit / (1024 * 1024))} MB."}
                if not data:
                    return {"ok": False, "status": 502, "error": "Empty image response."}
                if _looks_like_html_or_svg_payload(data):
                    return {"ok": False, "status": 415, "error": "Upstream response did not contain safe raster image data."}

                return {
                    "ok": True,
                    "finalUrl": validated_or_err,
                    "contentType": safe_mime,
                    "bytes": data,
                }
        except urllib.error.HTTPError as err:
            if 300 <= err.code < 400:
                location = err.headers.get("Location")
                if not location:
                    return {"ok": False, "status": 502, "error": f"Redirect ({err.code}) missing Location header."}
                current_url = urllib.parse.urljoin(validated_or_err, location)
                continue
            return {"ok": False, "status": 502, "error": f"Image server returned HTTP {err.code}."}
        except Exception as err:
            clean_msg, _is_tls, _retryable = _format_tls_or_network_error(err, "Failed to fetch web image.")
            return {"ok": False, "status": 502, "error": clean_msg}

    return {"ok": False, "status": 502, "error": "Too many redirects."}


def _clean_commons_file_title(raw_title: str) -> str:
    cleaned = re.sub(r"^File:", "", raw_title or "", flags=re.I)
    cleaned = re.sub(r"\.[a-z0-9]{2,5}$", "", cleaned, flags=re.I)
    cleaned = re.sub(r"[_]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def parse_bing_image_results(raw_html: str, limit: int = 8) -> list[dict]:
    images: list[dict] = []
    seen: set[str] = set()
    for match in re.finditer(r'\bm="(\{[^"]+\})"', raw_html or ""):
        if len(images) >= limit:
            break
        try:
            obj = json.loads(html_mod.unescape(match.group(1)))
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        murl = str(obj.get("murl") or "").strip()
        turl = str(obj.get("turl") or "").strip()
        purl = str(obj.get("purl") or "").strip()
        safe_img = _resolve_safe_http_url(murl)
        if not safe_img or _is_likely_unsafe_or_non_raster_image_url(safe_img):
            continue
        dedup_key = safe_img.split("#", 1)[0].lower()
        if dedup_key in seen:
            continue
        seen.add(dedup_key)
        safe_thumb = _resolve_safe_http_url(turl) or safe_img
        safe_source = _resolve_safe_http_url(purl) or safe_img
        host = (urllib.parse.urlparse(safe_source).hostname or "").replace("www.", "")
        title = _sanitize_markdown_alt(
            str(obj.get("t") or obj.get("desc") or "").strip(),
            _derive_image_title_from_url(safe_img),
        )
        images.append(
            {
                "title": title,
                "imageUrl": safe_img,
                "thumbnailUrl": safe_thumb,
                "sourceUrl": safe_source,
                "attribution": f"Bing Images · {host}" if host else "Bing Images",
                "provider": "bing-images",
            }
        )
    return images


def _search_bing_images(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    count = min(24, max(10, limit * 2 + 6))
    candidates = [
        f"https://www.bing.com/images/async?q={encoded}&first=1&count={count}&adlt=moderate",
        f"https://www.bing.com/images/search?q={encoded}&form=HDRSC2&first=1",
    ]
    any_ok = False
    for url in candidates:
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": WEB_USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                },
            )
            with _open_public_request(req, timeout=6.5) as res:
                if res.status != 200:
                    continue
                any_ok = True
                raw = res.read(450_000)
                encoding = (res.headers.get("Content-Encoding") or "").lower()
                if encoding == "gzip" or raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                body = raw.decode("utf-8", errors="replace")
                parsed = parse_bing_image_results(body, limit)
                if parsed:
                    return ("bing-images", True, parsed)
        except Exception:
            continue
    return ("bing-images", any_ok, [])


def _search_wikipedia_page_images(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    url = (
        f"https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch={encoded}"
        f"&gsrlimit={min(10, limit + 4)}&prop=pageimages|info&piprop=thumbnail|original&pithumbsize=1200&inprop=url&format=json"
    )
    ok, data = _fetch_api_json(url, timeout=6.0)
    if not ok or not isinstance(data, dict):
        return ("wikipedia-images", False, [])
    pages_dict = (data.get("query") or {}).get("pages") or {}
    pages = sorted(pages_dict.values(), key=lambda p: p.get("index", 999))
    images: list[dict] = []
    for page in pages:
        if len(images) >= limit:
            break
        thumb = page.get("thumbnail") or {}
        orig = page.get("original") or {}
        thumb_src = thumb.get("source")
        orig_src = orig.get("source")
        chosen = (
            thumb_src
            if thumb_src and not _is_likely_unsafe_or_non_raster_image_url(thumb_src)
            else (orig_src if orig_src and not _is_likely_unsafe_or_non_raster_image_url(orig_src) else None)
        )
        if not chosen:
            continue
        safe_img = _resolve_safe_http_url(chosen)
        if not safe_img:
            continue
        w = thumb.get("width") if chosen == thumb_src else orig.get("width")
        h = thumb.get("height") if chosen == thumb_src else orig.get("height")
        if (w and w < 120) or (h and h < 90):
            continue
        title = _sanitize_markdown_alt(page.get("title"), _derive_image_title_from_url(safe_img))
        source_url = _resolve_safe_http_url(page.get("fullurl") or "") or (
            f"https://en.wikipedia.org/wiki/{urllib.parse.quote((page.get('title') or '').replace(' ', '_'))}"
        )
        images.append(
            {
                "title": title,
                "imageUrl": safe_img,
                "thumbnailUrl": _resolve_safe_http_url(thumb_src or "") or safe_img,
                "sourceUrl": source_url,
                "width": w,
                "height": h,
                "attribution": "Wikipedia",
                "provider": "wikipedia-images",
            }
        )
    return ("wikipedia-images", True, images)


def _search_wikimedia_commons_images(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    url = (
        f"https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch={encoded}"
        f"&gsrlimit={min(12, limit + 6)}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1200&format=json"
    )
    ok, data = _fetch_api_json(url, timeout=6.5)
    if not ok or not isinstance(data, dict):
        return ("wikimedia-commons", False, [])
    pages_dict = (data.get("query") or {}).get("pages") or {}
    pages = sorted(pages_dict.values(), key=lambda p: p.get("index", 999))
    images: list[dict] = []
    for page in pages:
        if len(images) >= limit:
            break
        infos = page.get("imageinfo") or []
        if not infos:
            continue
        info = infos[0] or {}
        if not normalize_safe_image_mime(info.get("mime")):
            continue
        raw_img = (
            info.get("thumburl")
            if (info.get("width") and info.get("width") > 1600 and info.get("thumburl"))
            else info.get("url")
        ) or info.get("thumburl")
        if not raw_img:
            continue
        safe_img = _resolve_safe_http_url(raw_img)
        if not safe_img or _is_likely_unsafe_or_non_raster_image_url(safe_img):
            continue
        use_thumb = raw_img == info.get("thumburl")
        w = info.get("thumbwidth") or info.get("width") if use_thumb else info.get("width")
        h = info.get("thumbheight") or info.get("height") if use_thumb else info.get("height")
        if (w and w < 180) or (h and h < 120):
            continue
        title = _sanitize_markdown_alt(_clean_commons_file_title(page.get("title") or ""), _derive_image_title_from_url(safe_img))
        meta = info.get("extmetadata") or {}
        artist = _strip_html_tags((meta.get("Artist") or {}).get("value") or "")[:60]
        lic = _strip_html_tags((meta.get("LicenseShortName") or {}).get("value") or "")[:40]
        attribution = " · ".join(p for p in (artist, lic) if p) or "Wikimedia Commons"
        images.append(
            {
                "title": title,
                "imageUrl": safe_img,
                "thumbnailUrl": _resolve_safe_http_url(info.get("thumburl") or "") or safe_img,
                "sourceUrl": _resolve_safe_http_url(info.get("descriptionurl") or "") or safe_img,
                "width": w,
                "height": h,
                "attribution": attribution,
                "provider": "wikimedia-commons",
            }
        )
    return ("wikimedia-commons", True, images)


def _search_openverse_images(encoded: str, limit: int) -> tuple[str, bool, list[dict]]:
    url = f"https://api.openverse.org/v1/images/?q={encoded}&page_size={min(10, limit + 2)}&mature=false"
    ok, data = _fetch_api_json(url, timeout=3.5)
    if not ok or not isinstance(data, dict):
        return ("openverse", False, [])
    images: list[dict] = []
    for item in data.get("results") or []:
        if len(images) >= limit:
            break
        safe_img = _resolve_safe_http_url(item.get("url") or "")
        if not safe_img or _is_likely_unsafe_or_non_raster_image_url(safe_img):
            continue
        w = item.get("width")
        h = item.get("height")
        if (w and w < 180) or (h and h < 120):
            continue
        title = _sanitize_markdown_alt(item.get("title"), _derive_image_title_from_url(safe_img))
        lic = (item.get("license") or "").upper()
        attribution = " · ".join(p for p in (item.get("creator") or "", lic, item.get("source") or "") if p) or "Openverse"
        images.append(
            {
                "title": title,
                "imageUrl": safe_img,
                "thumbnailUrl": _resolve_safe_http_url(item.get("thumbnail") or "") or safe_img,
                "sourceUrl": _resolve_safe_http_url(item.get("foreign_landing_url") or "") or safe_img,
                "width": w,
                "height": h,
                "attribution": attribution,
                "provider": "openverse",
            }
        )
    return ("openverse", True, images)


def interleave_image_results(
    buckets: list[tuple[str, list[dict]]], limit: int
) -> tuple[list[dict], list[str]]:
    non_empty = [(name, items) for name, items in buckets if items]
    seen: set[str] = set()
    merged: list[dict] = []
    providers: list[str] = []
    cursors = [0] * len(non_empty)

    progressed = True
    while len(merged) < limit and progressed:
        progressed = False
        for i, (name, items) in enumerate(non_empty):
            if len(merged) >= limit:
                break
            while cursors[i] < len(items):
                candidate = items[cursors[i]]
                cursors[i] += 1
                key = str(candidate.get("imageUrl") or "").split("#", 1)[0].lower()
                if not key or key in seen:
                    continue
                seen.add(key)
                merged.append(candidate)
                if name not in providers:
                    providers.append(name)
                progressed = True
                break
    return merged, providers


def search_web_images_free(raw_query: str, max_results: int = 6) -> dict:
    query = (raw_query or "").strip()
    limit = max(1, min(10, int(max_results or 6)))
    if not query:
        return {"ok": False, "query": "", "images": [], "error": "Image search query is required."}

    encoded = urllib.parse.quote(query)
    with ThreadPoolExecutor(max_workers=3) as executor:
        futures = [
            executor.submit(_search_bing_images, encoded, limit),
            executor.submit(_search_wikipedia_page_images, encoded, limit),
            executor.submit(_search_wikimedia_commons_images, encoded, limit),
        ]
        outcomes = [f.result() for f in futures]

    any_ok = any(ok for _name, ok, _items in outcomes)
    images, providers = interleave_image_results([(name, items) for name, _ok, items in outcomes], limit)

    # Only query Openverse as fallback if primary providers returned fewer than requested images
    if len(images) < limit:
        ov_name, ov_ok, ov_items = _search_openverse_images(encoded, limit)
        any_ok = any_ok or ov_ok
        if ov_items:
            outcomes.append((ov_name, ov_ok, ov_items))
            images, providers = interleave_image_results([(name, items) for name, _ok, items in outcomes], limit)

    if images:
        return {"ok": True, "query": query, "provider": "+".join(providers), "images": images}
    if any_ok:
        return {"ok": True, "query": query, "provider": "web-images", "images": []}
    return {
        "ok": False,
        "query": query,
        "images": [],
        "error": "Image search providers are unreachable offline or temporarily unavailable.",
    }


LATEX_ENGINES = ("tectonic", "xelatex", "pdflatex", "lualatex")
MAX_LATEX_SOURCE_BYTES = 512 * 1024
LATEX_COMPILE_TIMEOUT_SEC = 25


def _summarize_latex_log(stdout: str, stderr: str) -> str:
    combined = f"{stdout or ''}\n{stderr or ''}".strip()
    if not combined:
        return "LaTeX compilation failed without output."
    lines = combined.splitlines()
    for idx, line in enumerate(lines):
        if line.startswith("!"):
            return "\n".join(lines[idx : idx + 12])[:2000]
    return "\n".join(lines[-16:])[:2000]


_ALLOWED_LATEX_ENV_KEYS = {
    "PATH",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "APPDATA",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "SYSTEMROOT",
    "WINDIR",
}


def build_safe_latex_env(source_env: dict[str, str] | None = None) -> dict[str, str]:
    src = os.environ if source_env is None else source_env
    safe_env: dict[str, str] = {}
    for key, value in src.items():
        upper = key.upper()
        if (
            upper in _ALLOWED_LATEX_ENV_KEYS
            or upper.startswith("TEX")
            or upper.startswith("KPSE")
        ):
            safe_env[key] = value
    safe_env["openin_any"] = "p"
    safe_env["openout_any"] = "p"
    return safe_env


def compile_latex_local(raw_source: str) -> dict:
    source = raw_source.strip() if isinstance(raw_source, str) else ""
    if not source:
        return {"ok": False, "available": False, "error": "LaTeX source is required."}
    if len(source.encode("utf-8")) > MAX_LATEX_SOURCE_BYTES:
        return {"ok": False, "available": False, "error": "LaTeX source exceeds the 512 KB size limit."}

    engine_name: str | None = None
    engine_bin: str | None = None
    for candidate in LATEX_ENGINES:
        found = shutil.which(candidate)
        if found:
            engine_name = candidate
            engine_bin = found
            break

    if not engine_name or not engine_bin:
        return {
            "ok": False,
            "available": False,
            "error": "No local TeX compiler installed (tectonic, xelatex, pdflatex, or lualatex). Using built-in PDF engine.",
        }

    safe_env = build_safe_latex_env()

    with tempfile.TemporaryDirectory(prefix="foundry-tex-") as tmp_dir:
        tex_path = Path(tmp_dir) / "document.tex"
        pdf_path = Path(tmp_dir) / "document.pdf"
        tex_path.write_text(source, encoding="utf-8")

        try:
            if engine_name == "tectonic":
                proc = subprocess.run(
                    [engine_bin, "--untrusted", "-o", tmp_dir, str(tex_path)],
                    cwd=tmp_dir,
                    env=safe_env,
                    shell=False,
                    capture_output=True,
                    text=True,
                    timeout=LATEX_COMPILE_TIMEOUT_SEC,
                )
            else:
                args = [
                    engine_bin,
                    "-no-shell-escape",
                    "-interaction=nonstopmode",
                    "-halt-on-error",
                    "-output-directory",
                    tmp_dir,
                    str(tex_path),
                ]
                proc = subprocess.run(
                    args,
                    cwd=tmp_dir,
                    env=safe_env,
                    shell=False,
                    capture_output=True,
                    text=True,
                    timeout=LATEX_COMPILE_TIMEOUT_SEC,
                )
                if proc.returncode == 0:
                    try:
                        subprocess.run(
                            args,
                            cwd=tmp_dir,
                            env=safe_env,
                            shell=False,
                            capture_output=True,
                            text=True,
                            timeout=LATEX_COMPILE_TIMEOUT_SEC,
                        )
                    except Exception:
                        pass

            if proc.returncode != 0 or not pdf_path.is_file():
                return {
                    "ok": False,
                    "available": True,
                    "engine": engine_name,
                    "error": _summarize_latex_log(proc.stdout, proc.stderr),
                }

            pdf_bytes = pdf_path.read_bytes()
            if len(pdf_bytes) < 8 or not pdf_bytes.startswith(b"%PDF-"):
                return {
                    "ok": False,
                    "available": True,
                    "engine": engine_name,
                    "error": f"{engine_name} produced an invalid PDF output.",
                }

            return {
                "ok": True,
                "available": True,
                "engine": engine_name,
                "pdfBase64": base64.b64encode(pdf_bytes).decode("ascii"),
            }
        except subprocess.TimeoutExpired:
            return {
                "ok": False,
                "available": True,
                "engine": engine_name,
                "error": f"{engine_name} timed out after {LATEX_COMPILE_TIMEOUT_SEC} seconds.",
            }
        except Exception as err:
            return {
                "ok": False,
                "available": True,
                "engine": engine_name,
                "error": str(err) or "LaTeX compilation failed.",
            }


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
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)

    def _read_raw_body(self) -> bytes | None:
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length header"})
            return None
        if length < 0:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length header"})
            return None
        if length > MAX_REQUEST_BODY_BYTES:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Request payload too large"})
            return None
        return self.rfile.read(length) if length > 0 else b""

    def _read_json_body(self) -> dict | None:
        raw = self._read_raw_body()
        if raw is None:
            return None
        if not raw:
            return {}
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}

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
        elif parsed.path == "/api/openai/models":
            self._handle_openai_models()
        elif parsed.path == "/api/voice/health":
            self._handle_voice_health()
        elif parsed.path == "/api/storage/state":
            self._handle_storage_state()
        elif parsed.path == "/api/storage/routines":
            self._handle_storage_get_routines()
        elif parsed.path == "/api/storage/search":
            self._handle_storage_search(parsed.query)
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
        elif parsed.path == "/api/openai/chat":
            self._handle_openai_chat()
        elif parsed.path == "/api/voice/tts":
            self._handle_voice_tts()
        elif parsed.path == "/api/voice/stt":
            self._handle_voice_stt()
        elif parsed.path == "/api/storage/sessions":
            self._handle_storage_save_sessions()
        elif parsed.path == "/api/storage/routines":
            self._handle_storage_save_routines()
        elif parsed.path == "/api/storage/migrate":
            self._handle_storage_migrate()
        elif parsed.path.startswith("/api/storage/kv/"):
            key = urllib.parse.unquote(parsed.path[len("/api/storage/kv/") :])
            self._handle_storage_save_kv(key)
        elif parsed.path == "/api/workspace/bind":
            self._handle_workspace_bind()
        elif parsed.path == "/api/workspace/write":
            self._handle_workspace_write()
        elif parsed.path == "/api/workspace/delete":
            self._handle_workspace_delete()
        elif parsed.path == "/api/workspace/exec":
            self._handle_workspace_exec()
        elif parsed.path == "/api/web/fetch":
            self._handle_web_fetch()
        elif parsed.path == "/api/web/search":
            self._handle_web_search()
        elif parsed.path == "/api/web/images":
            self._handle_web_images()
        elif parsed.path == "/api/web/image":
            self._handle_web_image()
        elif parsed.path == "/api/latex/compile":
            self._handle_latex_compile()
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
            with _OLLAMA_OPENER.open(f"{base}/api/version", timeout=3.0) as v_res:
                v_data = json.loads(v_res.read().decode("utf-8"))
                version = v_data.get("version")
        except Exception:
            version = None

        try:
            with _OLLAMA_OPENER.open(f"{base}/api/tags", timeout=3.5) as t_res:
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
            with _OLLAMA_OPENER.open(f"{base}/api/ps", timeout=4.0) as res:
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
        if payload is None:
            return
        req = urllib.request.Request(
            f"{base}/api/generate",
            data=json.dumps({"model": payload.get("model"), "keep_alive": 0}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _OLLAMA_OPENER.open(req, timeout=10.0) as res:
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
        if body is None:
            return
        req = urllib.request.Request(
            f"{base}{upstream_path}",
            data=body,
            headers={"Content-Type": "application/json"},
            method=method,
        )
        try:
            with _OLLAMA_OPENER.open(req, timeout=timeout) as res:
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
        if body is None:
            return
        req = urllib.request.Request(
            f"{base}{upstream_path}",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            upstream = _OLLAMA_OPENER.open(req, timeout=300.0)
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
        except Exception as err:
            try:
                err_line = f'\n{json.dumps({"error": f"Ollama stream interrupted: {err}"})}\n'.encode("utf-8")
                self.wfile.write(err_line)
                self.wfile.flush()
            except Exception:
                pass

    def _handle_voice_health(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        raw_url = self.headers.get("x-voice-url") or (qs.get("url", [None])[0])
        base = normalize_safe_voice_base(raw_url)
        if not base:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Missing or invalid local voice server URL."},
            )
            return

        headers = _build_voice_auth_headers(base)
        state_lock = threading.Lock()
        any_reachable = False
        voice_endpoint_reachable = False
        ollama_tags_fallback_used = False
        last_error = ""

        def probe_json(url: str, is_voice_specific: bool = False) -> object | None:
            nonlocal any_reachable, voice_endpoint_reachable, last_error
            req = urllib.request.Request(url, headers=headers, method="GET")
            try:
                with _OLLAMA_OPENER.open(req, timeout=4.5) as res:
                    if res.status < 200 or res.status >= 300:
                        with state_lock:
                            last_error = f"HTTP {res.status}"
                        return None
                    with state_lock:
                        any_reachable = True
                        if is_voice_specific:
                            voice_endpoint_reachable = True
                    raw = res.read(2 * 1024 * 1024)
                    try:
                        return json.loads(raw.decode("utf-8"))
                    except Exception:
                        return None
            except urllib.error.HTTPError as err:
                with state_lock:
                    last_error = f"HTTP {err.code}"
                return None
            except Exception as err:
                with state_lock:
                    last_error = str(err) or "Connection refused"
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            models_future = pool.submit(probe_json, f"{base}/models", False)
            voices_future = pool.submit(probe_json, f"{base}/audio/voices", True)
            models_payload = models_future.result()
            voices_payload = voices_future.result()

        discovered_models: list[str] = []
        discovered_voices: list[str] = []

        if isinstance(models_payload, dict) and isinstance(models_payload.get("data"), list):
            for item in models_payload["data"]:
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
                    discovered_models.append(item["id"].strip())

        if not discovered_models:
            origin_parsed = urllib.parse.urlparse(base)
            origin = f"{origin_parsed.scheme}://{origin_parsed.netloc}"
            tags_payload = probe_json(f"{origin}/api/tags", False)
            if isinstance(tags_payload, dict) and isinstance(tags_payload.get("models"), list):
                ollama_tags_fallback_used = True
                for item in tags_payload["models"]:
                    if not isinstance(item, dict):
                        continue
                    raw_name = item.get("name") if isinstance(item.get("name"), str) else item.get("model")
                    if isinstance(raw_name, str) and raw_name.strip():
                        discovered_models.append(raw_name.strip())

        if voices_payload is not None:
            raw_voices: list[object] = []
            if isinstance(voices_payload, list):
                raw_voices = voices_payload
            elif isinstance(voices_payload, dict):
                if isinstance(voices_payload.get("voices"), list):
                    raw_voices = voices_payload["voices"]
                elif isinstance(voices_payload.get("data"), list):
                    raw_voices = voices_payload["data"]
            for v in raw_voices:
                if isinstance(v, str) and v.strip():
                    discovered_voices.append(v.strip())
                elif isinstance(v, dict):
                    vid = v.get("id") if v.get("id") is not None else v.get("name")
                    if isinstance(vid, str) and vid.strip():
                        discovered_voices.append(vid.strip())

        if not any_reachable:
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {
                    "ok": False,
                    "models": [],
                    "voices": [],
                    "error": f"Could not connect to local voice server ({last_error or 'unreachable'}).",
                },
            )
            return

        unique_models = list(dict.fromkeys(discovered_models))[:100]
        unique_voices = list(dict.fromkeys(discovered_voices))[:200]
        has_voice_models = (
            voice_endpoint_reachable
            or len(unique_voices) > 0
            or any(VOICE_MODEL_HINT_RE.search(m) for m in unique_models)
        )
        result: dict[str, object] = {
            "ok": True,
            "models": unique_models,
            "voices": unique_voices,
            "hasVoiceModels": has_voice_models,
        }
        if not has_voice_models and (ollama_tags_fallback_used or unique_models):
            result["warning"] = (
                "Server is reachable, but no audio/voice models or voices were detected. "
                "Pull a voice model (e.g. lfm3-audio or phonon) or point to a local TTS/STT server."
            )
        self._send_json(HTTPStatus.OK, result)

    def _handle_voice_tts(self) -> None:
        base = normalize_safe_voice_base(self.headers.get("x-voice-url"))
        if not base:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Missing or invalid local TTS server URL."},
            )
            return

        payload = self._read_json_body()
        if payload is None:
            return
        raw_input = payload.get("input")
        input_text = raw_input.strip() if isinstance(raw_input, str) else ""
        if not input_text:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Missing text input for speech synthesis."},
            )
            return
        if len(input_text) > 4096:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "TTS chunk exceeds maximum length of 4096 characters."},
            )
            return

        raw_model = payload.get("model")
        model = raw_model.strip()[:128] if isinstance(raw_model, str) and raw_model.strip() else "kokoro"
        raw_voice = payload.get("voice")
        voice = raw_voice.strip()[:128] if isinstance(raw_voice, str) and raw_voice.strip() else "af_heart"
        raw_format = payload.get("response_format")
        fmt_candidate = raw_format.strip().lower() if isinstance(raw_format, str) else "mp3"
        response_format = fmt_candidate if fmt_candidate in ALLOWED_TTS_FORMATS else "mp3"
        try:
            raw_speed = float(payload.get("speed", 1.0))
            if raw_speed != raw_speed or raw_speed in (float("inf"), float("-inf")):
                speed = 1.0
            else:
                speed = max(0.5, min(2.0, raw_speed))
        except Exception:
            speed = 1.0

        upstream_body = json.dumps(
            {
                "model": model,
                "input": input_text,
                "voice": voice,
                "response_format": response_format,
                "speed": speed,
            }
        ).encode("utf-8")
        headers = _build_voice_auth_headers(base, {"Content-Type": "application/json"})
        req = urllib.request.Request(
            f"{base}/audio/speech",
            data=upstream_body,
            headers=headers,
            method="POST",
        )

        try:
            upstream = _OLLAMA_OPENER.open(req, timeout=45.0)
        except urllib.error.HTTPError as err:
            try:
                err_text = err.read(4096).decode("utf-8", errors="replace").strip()
            except Exception:
                err_text = ""
            status = err.code or HTTPStatus.BAD_GATEWAY
            self._send_json(
                status,
                {"error": err_text[:400] or f"Local TTS server returned HTTP {err.code}"},
            )
            return
        except Exception as err:
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {"error": str(err) or "Failed to reach local TTS server."},
            )
            return

        with upstream:
            declared_len_raw = upstream.headers.get("Content-Length")
            if declared_len_raw:
                try:
                    if int(declared_len_raw) > MAX_TTS_RESPONSE_BYTES:
                        self._send_json(
                            HTTPStatus.BAD_GATEWAY,
                            {"error": "Local TTS audio response exceeded 25 MB safety cap."},
                        )
                        return
                except ValueError:
                    pass

            raw_ct = (upstream.headers.get("Content-Type") or "").lower()
            if raw_ct.startswith("audio/") or raw_ct.split(";", 1)[0].strip() == "application/octet-stream":
                safe_ct = raw_ct.split(";", 1)[0].strip()
            elif response_format == "wav":
                safe_ct = "audio/wav"
            elif response_format in ("ogg", "opus"):
                safe_ct = "audio/ogg"
            else:
                safe_ct = "audio/mpeg"

            total_bytes = 0
            started_streaming = False
            try:
                while True:
                    chunk = upstream.read(65536)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > MAX_TTS_RESPONSE_BYTES:
                        if not started_streaming:
                            self._send_json(
                                HTTPStatus.BAD_GATEWAY,
                                {"error": "Local TTS audio response exceeded 25 MB safety cap."},
                            )
                        return
                    if not started_streaming:
                        started_streaming = True
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", safe_ct)
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.send_header("Referrer-Policy", "no-referrer")
                        self.end_headers()
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as err:
                if not started_streaming:
                    self._send_json(
                        HTTPStatus.BAD_GATEWAY,
                        {"error": str(err) or "Failed to read audio stream from local TTS server."},
                    )
                return

            if not started_streaming:
                self._send_json(
                    HTTPStatus.BAD_GATEWAY,
                    {"error": "Local TTS server returned empty audio."},
                )

    def _handle_voice_stt(self) -> None:
        base = normalize_safe_voice_base(self.headers.get("x-voice-stt-url"))
        if not base:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Missing or invalid local STT server URL."},
            )
            return

        req_ct = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        is_binary = req_ct.startswith("audio/") or req_ct == "application/octet-stream"

        audio_bytes = b""
        raw_mime_input = "audio/webm"
        raw_model_input: object = None
        raw_language_input: object = None

        if is_binary:
            try:
                content_length = int(self.headers.get("Content-Length", "0") or "0")
            except ValueError:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "Invalid Content-Length header."},
                )
                return
            if content_length <= 0 or content_length > MAX_STT_AUDIO_BYTES:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "Audio recording is empty or exceeds the 15 MB limit."},
                )
                return
            audio_bytes = self.rfile.read(content_length)
            raw_mime_input = (
                self.headers.get("x-voice-stt-mime")
                or self.headers.get("Content-Type")
                or "audio/webm"
            )
            raw_model_input = self.headers.get("x-voice-stt-model")
            raw_language_input = self.headers.get("x-voice-stt-language")
        else:
            payload = self._read_json_body()
            if payload is None:
                return
            raw_b64 = payload.get("audioBase64")
            audio_b64 = raw_b64.strip() if isinstance(raw_b64, str) else ""
            if not audio_b64:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "Missing recorded audio payload."},
                )
                return
            try:
                audio_bytes = base64.b64decode(audio_b64, validate=True)
            except Exception:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "Invalid base64 audio payload."},
                )
                return
            raw_mime_input = (
                payload.get("mimeType") if isinstance(payload.get("mimeType"), str) else "audio/webm"
            )
            raw_model_input = payload.get("model")
            raw_language_input = (
                payload.get("language")
                if payload.get("language") is not None
                else self.headers.get("x-voice-stt-language")
            )

        if len(audio_bytes) == 0 or len(audio_bytes) > MAX_STT_AUDIO_BYTES:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Audio recording is empty or exceeds the 15 MB limit."},
            )
            return

        raw_mime = raw_mime_input.split(";", 1)[0].strip().lower()
        ext = ALLOWED_STT_MIMES.get(raw_mime, "webm")
        safe_mime = raw_mime if raw_mime in ALLOWED_STT_MIMES else "audio/webm"
        model = (
            raw_model_input.strip()[:128]
            if isinstance(raw_model_input, str) and raw_model_input.strip()
            else "whisper-1"
        )
        safe_language = sanitize_stt_language_param(raw_language_input)

        fields: list[tuple[str, str]] = [
            ("model", model),
            ("response_format", "json"),
        ]
        if safe_language:
            fields.append(("language", safe_language))

        multipart_ct, multipart_body = _build_multipart_form_data(
            fields,
            ("file", f"speech.{ext}", safe_mime, audio_bytes),
        )
        headers = _build_voice_auth_headers(base, {"Content-Type": multipart_ct})
        req = urllib.request.Request(
            f"{base}/audio/transcriptions",
            data=multipart_body,
            headers=headers,
            method="POST",
        )

        try:
            with _OLLAMA_OPENER.open(req, timeout=45.0) as res:
                raw_text = res.read(4 * 1024 * 1024).decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            try:
                err_text = err.read(4096).decode("utf-8", errors="replace").strip()
            except Exception:
                err_text = ""
            status = err.code or HTTPStatus.BAD_GATEWAY
            self._send_json(
                status,
                {
                    "ok": False,
                    "error": err_text[:400] or f"Local STT server returned HTTP {err.code}",
                },
            )
            return
        except Exception as err:
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {"ok": False, "error": str(err) or "Failed to reach local STT server."},
            )
            return

        transcript = ""
        try:
            parsed_resp = json.loads(raw_text)
            if isinstance(parsed_resp, dict) and isinstance(parsed_resp.get("text"), str):
                transcript = parsed_resp["text"].strip()
        except Exception:
            transcript = raw_text.strip()

        self._send_json(HTTPStatus.OK, {"ok": True, "text": transcript})

    def _handle_workspace_bind(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        raw_dir = str(data.get("directory") or "").strip()
        if not raw_dir:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Directory path is required."})
            return
        resolved = Path(os.path.realpath(raw_dir))
        if not resolved.is_dir():
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Directory not found: {resolved}"})
            return
        if is_sensitive_system_directory(str(resolved)):
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"ok": False, "error": "Binding sensitive system or credential directories is blocked."},
            )
            return
        files = scan_directory_files(str(resolved))
        self._send_json(HTTPStatus.OK, {"ok": True, "directory": str(resolved), "files": files})

    def _handle_workspace_write(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        directory = str(data.get("directory") or "").strip()
        rel_path = str(data.get("path") or "").strip()
        content = str(data.get("content") if data.get("content") is not None else "")
        status, target, err_msg = resolve_safe_write_path(directory, rel_path)
        if target is None:
            self._send_json(status, {"ok": False, "error": err_msg or "Write denied."})
            return
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
            self._send_json(HTTPStatus.OK, {"ok": True, "path": rel_path})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_workspace_delete(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        directory = str(data.get("directory") or "").strip()
        rel_path = str(data.get("path") or "").strip()
        status, body = delete_workspace_file(directory, rel_path)
        self._send_json(status, body)

    def _handle_workspace_exec(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        command = str(data.get("command") or "").strip()
        directory = str(data.get("directory") or "").strip()
        files = data.get("files") or {}

        if not command:
            self._send_json(HTTPStatus.BAD_REQUEST, {"exitCode": 1, "stdout": "", "stderr": "Empty command"})
            return

        if directory and Path(directory).is_dir():
            cwd = str(Path(os.path.realpath(directory)))
            if is_sensitive_system_directory(cwd):
                self._send_json(
                    HTTPStatus.FORBIDDEN,
                    {
                        "exitCode": 1,
                        "stdout": "",
                        "stderr": "Running commands inside sensitive system or credential directories is blocked.",
                    },
                )
                return
            self._run_subprocess(command, cwd)
            return

        with tempfile.TemporaryDirectory(prefix="foundry-exec-") as tmp_dir:
            if isinstance(files, dict):
                for rel, content in files.items():
                    _st, target, _err = resolve_safe_write_path(tmp_dir, str(rel))
                    if target is not None:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_text(str(content), encoding="utf-8")
            self._run_subprocess(command, tmp_dir)

    @staticmethod
    def _resolve_python3_command(command: str) -> str:
        stripped = command.lstrip()
        if not re.match(r"^python3(?:\s|$)", stripped, re.IGNORECASE):
            return command
        py3_path = shutil.which("python3")
        is_windows_stub = (
            os.name == "nt"
            and (not py3_path or "windowsapps" in py3_path.lower())
        )
        if not py3_path or is_windows_stub:
            exe = f'"{sys.executable}"' if " " in sys.executable else sys.executable
            return re.sub(r"^python3(?=\s|$)", lambda _m: exe, stripped, count=1, flags=re.IGNORECASE)
        return command

    def _run_subprocess(self, command: str, cwd: str) -> None:
        try:
            resolved_command = self._resolve_python3_command(command)
            extra_kwargs: dict[str, object] = {}
            create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            if os.name == "nt" and create_no_window:
                extra_kwargs["creationflags"] = create_no_window
            proc = subprocess.run(
                resolved_command,
                cwd=cwd,
                env=build_safe_subprocess_env(),
                shell=True,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=15,
                **extra_kwargs,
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

    def _handle_web_fetch(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        raw_url = str(data.get("url") or "").strip()
        max_chars = int(data.get("maxChars") or 14000)
        result = fetch_public_url_as_markdown(raw_url, max_chars)
        self._send_json(HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST, result)

    def _handle_web_search(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        query = str(data.get("query") or "").strip()
        max_results = int(data.get("maxResults") or 6)
        raw_topic = str(data.get("topic") or "").strip().lower()
        raw_recency = str(data.get("recency") or "").strip().lower()
        topic = raw_topic if raw_topic in ("news", "general") else None
        recency = raw_recency if raw_recency in _DDG_RECENCY_MAP else None
        result = search_web_free(query, max_results, topic=topic, recency=recency)
        self._send_json(HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_GATEWAY, result)

    def _handle_web_images(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        query = str(data.get("query") or "").strip()
        max_results = int(data.get("maxResults") or 6)
        result = search_web_images_free(query, max_results)
        self._send_json(HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_GATEWAY, result)

    def _handle_web_image(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        raw_url = str(data.get("url") or "").strip()
        if not raw_url:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Image URL is required."})
            return
        result = fetch_public_web_image(raw_url)
        if not result.get("ok"):
            self._send_json(int(result.get("status") or 502), {"ok": False, "error": result.get("error") or "Image fetch failed."})
            return
        img_bytes = result["bytes"]
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", str(result["contentType"]))
        self.send_header("Content-Length", str(len(img_bytes)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "private, max-age=300")
        self.end_headers()
        self.wfile.write(img_bytes)

    def _handle_latex_compile(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        source = data.get("source") if isinstance(data.get("source"), str) else ""
        if not source.strip():
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "available": False, "error": "LaTeX source is required."},
            )
            return
        result = compile_latex_local(source)
        self._send_json(HTTPStatus.OK, result)

    def _get_openai_base(self) -> str | None:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        raw = self.headers.get("x-openai-url") or (qs.get("url", [None])[0])
        return normalize_openai_base(raw)

    def _handle_openai_models(self) -> None:
        base = self._get_openai_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid OpenAI-compatible URL."})
            return
        headers = {"Accept": "application/json"}
        api_key = (self.headers.get("x-provider-key") or "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        req = urllib.request.Request(f"{base}/models", headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=5.0, context=_get_public_ssl_context()) as res:
                raw = res.read()
                self.send_response(res.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        except urllib.error.HTTPError as err:
            err_body = err.read().decode("utf-8", errors="replace") if err.fp else f"HTTP {err.code}"
            self._send_json(err.code, {"ok": False, "error": err_body})
        except Exception as err:
            err_msg, _, _ = _format_tls_or_network_error(err, base)
            self._send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": err_msg})

    def _handle_openai_chat(self) -> None:
        base = self._get_openai_base()
        if not base:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid OpenAI-compatible URL."})
            return
        raw_body = self._read_raw_body()
        if raw_body is None:
            return
        headers = {"Content-Type": "application/json"}
        api_key = (self.headers.get("x-provider-key") or "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        is_stream = False
        try:
            parsed_body = json.loads(raw_body.decode("utf-8"))
            is_stream = bool(parsed_body.get("stream"))
        except Exception:
            is_stream = False
        req = urllib.request.Request(f"{base}/chat/completions", data=raw_body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=600.0, context=_get_public_ssl_context()) as res:
                if not is_stream:
                    body = res.read()
                    self.send_response(res.status)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache, no-transform")
                self.end_headers()
                while True:
                    chunk = res.read(4096)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except urllib.error.HTTPError as err:
            err_body = err.read().decode("utf-8", errors="replace") if err.fp else f"HTTP {err.code}"
            self._send_json(err.code, {"error": err_body})
        except Exception as err:
            err_msg, _, _ = _format_tls_or_network_error(err, base)
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": err_msg})

    def _handle_storage_state(self) -> None:
        try:
            state = get_sqlite_store().get_full_state()
            self._send_json(HTTPStatus.OK, {"ok": True, **state})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_save_sessions(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        sessions = data.get("sessions")
        if not isinstance(sessions, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "sessions array is required."})
            return
        try:
            get_sqlite_store().save_sessions(sessions)
            self._send_json(HTTPStatus.OK, {"ok": True, "count": len(sessions)})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_save_routines(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        routines = data.get("routines")
        if not isinstance(routines, list):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "routines array is required."})
            return
        try:
            get_sqlite_store().save_routines(routines)
            self._send_json(HTTPStatus.OK, {"ok": True, "count": len(routines)})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_get_routines(self) -> None:
        try:
            self._send_json(HTTPStatus.OK, {"ok": True, "routines": get_sqlite_store().get_routines()})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_save_kv(self, key: str) -> None:
        data = self._read_json_body()
        if data is None:
            return
        if not key.strip():
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Key is required."})
            return
        try:
            get_sqlite_store().save_kv(key, data.get("value"))
            self._send_json(HTTPStatus.OK, {"ok": True, "key": key})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_migrate(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        store = get_sqlite_store()
        try:
            sessions = data.get("sessions")
            routines = data.get("routines")
            kv = data.get("kv")
            if isinstance(sessions, list) and len(store.get_sessions()) == 0:
                store.save_sessions(sessions)
            if isinstance(routines, list) and len(store.get_routines()) == 0:
                store.save_routines(routines)
            if isinstance(kv, dict):
                for k, v in kv.items():
                    if store.get_kv(str(k)) is None:
                        store.save_kv(str(k), v)
            self._send_json(HTTPStatus.OK, {"ok": True, **store.get_full_state()})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err)})

    def _handle_storage_search(self, query_string: str) -> None:
        qs = urllib.parse.parse_qs(query_string)
        q = (qs.get("q", [""])[0] or "").strip()
        try:
            limit = int(qs.get("limit", ["25"])[0])
        except Exception:
            limit = 25
        try:
            hits = get_sqlite_store().search_history(q, limit)
            self._send_json(HTTPStatus.OK, {"ok": True, "query": q, "hits": hits})
        except Exception as err:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(err), "hits": []})

    def _serve_static(self, req_path: str) -> None:
        if not DIST_DIR.exists():
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Frontend build (dist/) not found. Run 'npm run build' or launch via start.bat."},
            )
            return

        dist_root = Path(os.path.realpath(DIST_DIR))
        clean = req_path.lstrip("/") or "index.html"
        target = Path(os.path.realpath(dist_root / clean))

        if (target != dist_root and dist_root not in target.parents) or not target.is_file():
            target = dist_root / "index.html"

        ext = target.suffix.lower()
        mime = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(str(target))[0]
        content = target.read_bytes()
        is_index = target.name == "index.html"
        if is_index:
            content = inject_foundry_token(content.decode("utf-8")).encode("utf-8")
            mime = "text/html; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if not is_index and target.name != "preview.html" and ext not in (".html", ".htm") and self.headers.get("Origin") == "null":
            self.send_header("Access-Control-Allow-Origin", "*")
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
