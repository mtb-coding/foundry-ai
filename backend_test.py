import json
import tempfile
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend import FoundryHandler, normalize_ollama_base, resolve_contained_path


class FakeOllamaHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        pass

    def do_GET(self) -> None:
        if self.path == "/api/version":
            data = json.dumps({"version": "0.6.2"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path == "/api/tags":
            data = json.dumps({"models": [{"name": "qwen2.5-coder:7b"}]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path == "/api/ps":
            data = json.dumps({"models": [{"name": "qwen2.5-coder:7b", "size": 4000, "size_vram": 4000}]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    def do_POST(self) -> None:
        if self.path == "/api/embed":
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = json.loads((self.rfile.read(length) if length > 0 else b"{}").decode("utf-8"))
            inputs = body.get("input", [])
            if isinstance(inputs, str):
                inputs = [inputs]
            vectors = [[0.25, 0.5, 0.75] for _ in inputs]
            data = json.dumps({"model": body.get("model", "nomic-embed-text"), "embeddings": vectors}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path == "/api/chat":
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.end_headers()
            self.wfile.write(b'{"message":{"content":"Hello "},"done":false}\n')
            self.wfile.flush()
            self.wfile.write(b'{"message":{"content":"world"},"done":true,"eval_count":2}\n')
            self.wfile.flush()


class BackendTest(unittest.TestCase):
    def test_normalize_ollama_base_and_containment(self) -> None:
        self.assertEqual(normalize_ollama_base("http://127.0.0.1:11434/"), "http://127.0.0.1:11434")
        self.assertIsNone(normalize_ollama_base("file:///etc/passwd"))
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNotNone(resolve_contained_path(tmp, "src/App.tsx"))
            self.assertIsNone(resolve_contained_path(tmp, "../../etc/passwd"))

    def test_health_ps_stream_and_workspace_exec(self) -> None:
        fake_ollama = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllamaHandler)
        ollama_port = fake_ollama.server_address[1]
        threading.Thread(target=fake_ollama.serve_forever, daemon=True).start()

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        proxy_port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()

        try:
            ps_req = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/ps",
                headers={"x-ollama-url": f"http://127.0.0.1:{ollama_port}"},
            )
            with urllib.request.urlopen(ps_req, timeout=3) as ps_res:
                ps_data = json.loads(ps_res.read().decode("utf-8"))
            self.assertEqual(ps_data["models"][0]["size_vram"], 4000)

            embed_req = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/embed",
                data=json.dumps({"model": "nomic-embed-text", "input": ["hello", "world"]}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-ollama-url": f"http://127.0.0.1:{ollama_port}",
                },
                method="POST",
            )
            with urllib.request.urlopen(embed_req, timeout=3) as emb_res:
                emb_data = json.loads(emb_res.read().decode("utf-8"))
            self.assertEqual(len(emb_data["embeddings"]), 2)
            self.assertEqual(emb_data["embeddings"][0], [0.25, 0.5, 0.75])

            with tempfile.TemporaryDirectory() as ws:
                write_req = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/workspace/write",
                    data=json.dumps({"directory": ws, "path": "hello.py", "content": "print('foundry-ok')"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(write_req, timeout=3) as w_res:
                    self.assertTrue(json.loads(w_res.read().decode("utf-8"))["ok"])
                self.assertEqual((Path(ws) / "hello.py").read_text(encoding="utf-8"), "print('foundry-ok')")

                exec_req = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/workspace/exec",
                    data=json.dumps({"directory": ws, "command": "python3 hello.py"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(exec_req, timeout=5) as e_res:
                    e_data = json.loads(e_res.read().decode("utf-8"))
                self.assertEqual(e_data["exitCode"], 0)
                self.assertIn("foundry-ok", e_data["stdout"])
        finally:
            proxy.shutdown()
            proxy.server_close()
            fake_ollama.shutdown()
            fake_ollama.server_close()


if __name__ == "__main__":
    unittest.main()
