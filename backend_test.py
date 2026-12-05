import json
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from backend import FoundryHandler, normalize_ollama_base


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

    def do_POST(self) -> None:
        if self.path == "/api/chat":
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.end_headers()
            self.wfile.write(b'{"message":{"content":"Hello "},"done":false}\n')
            self.wfile.flush()
            self.wfile.write(b'{"message":{"content":"world"},"done":true,"eval_count":2}\n')
            self.wfile.flush()


class BackendTest(unittest.TestCase):
    def test_normalize_ollama_base(self) -> None:
        self.assertEqual(normalize_ollama_base("http://127.0.0.1:11434/"), "http://127.0.0.1:11434")
        self.assertEqual(normalize_ollama_base("https://ollama.example.com/v1"), "https://ollama.example.com")
        self.assertIsNone(normalize_ollama_base("file:///etc/passwd"))
        self.assertIsNone(normalize_ollama_base("javascript:alert(1)"))

    def test_health_and_streaming_proxy(self) -> None:
        fake_ollama = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllamaHandler)
        ollama_port = fake_ollama.server_address[1]
        threading.Thread(target=fake_ollama.serve_forever, daemon=True).start()

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        proxy_port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()

        try:
            req = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/health",
                headers={"x-ollama-url": f"http://127.0.0.1:{ollama_port}"},
            )
            with urllib.request.urlopen(req, timeout=3) as res:
                payload = json.loads(res.read().decode("utf-8"))
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["version"], "0.6.2")
            self.assertEqual(payload["models"][0]["name"], "qwen2.5-coder:7b")

            chat_req = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/chat",
                data=json.dumps({"model": "qwen2.5-coder:7b", "messages": []}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-ollama-url": f"http://127.0.0.1:{ollama_port}",
                },
                method="POST",
            )
            with urllib.request.urlopen(chat_req, timeout=3) as chat_res:
                lines = chat_res.read().decode("utf-8").strip().splitlines()
            self.assertEqual(len(lines), 2)
            self.assertEqual(json.loads(lines[0])["message"]["content"], "Hello ")
            self.assertTrue(json.loads(lines[1])["done"])
        finally:
            proxy.shutdown()
            proxy.server_close()
            fake_ollama.shutdown()
            fake_ollama.server_close()


if __name__ == "__main__":
    unittest.main()
