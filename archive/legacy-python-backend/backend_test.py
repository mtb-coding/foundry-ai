import http.client
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend import (
    FOUNDRY_TOKEN,
    FoundryHandler,
    _fetch_api_json,
    compile_latex_local,
    delete_workspace_file,
    html_to_clean_markdown,
    inject_foundry_token,
    interleave_search_results,
    is_allowed_api_host,
    is_allowed_api_origin,
    is_blocked_ip_address,
    is_news_like_query,
    normalize_ollama_base,
    parse_bing_image_results,
    parse_duckduckgo_html_results,
    parse_google_news_rss,
    requires_foundry_token,
    resolve_contained_path,
    resolve_safe_write_path,
    search_web_images_free,
    tokens_match,
    validate_public_fetch_url,
    _search_wikipedia_page_images,
)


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
        self.assertIsNone(normalize_ollama_base("http://169.254.169.254/latest/meta-data/"))
        self.assertIsNone(normalize_ollama_base("http://user:pass@127.0.0.1:11434"))
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNotNone(resolve_contained_path(tmp, "src/App.tsx"))
            self.assertIsNone(resolve_contained_path(tmp, "../../etc/passwd"))
            with tempfile.TemporaryDirectory() as outside:
                link_dir = Path(tmp) / "escaped-dir"
                link_dir.symlink_to(outside)
                st, target, _err = resolve_safe_write_path(tmp, "escaped-dir/pwn.txt")
                self.assertEqual(st, 403)
                self.assertIsNone(target)

    def test_health_ps_stream_and_workspace_exec(self) -> None:
        fake_ollama = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllamaHandler)
        ollama_port = fake_ollama.server_address[1]
        threading.Thread(target=fake_ollama.serve_forever, daemon=True).start()

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        proxy_port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()

        try:
            unauth_ps = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/ps",
                headers={"x-ollama-url": f"http://127.0.0.1:{ollama_port}"},
            )
            with self.assertRaises(urllib.error.HTTPError) as unauth_ctx:
                urllib.request.urlopen(unauth_ps, timeout=3)
            self.assertEqual(unauth_ctx.exception.code, 401)

            ps_req = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/api/ollama/ps",
                headers={
                    "x-ollama-url": f"http://127.0.0.1:{ollama_port}",
                    "X-Foundry-Token": FOUNDRY_TOKEN,
                },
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
                    "X-Foundry-Token": FOUNDRY_TOKEN,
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
                    headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                    method="POST",
                )
                with urllib.request.urlopen(write_req, timeout=3) as w_res:
                    self.assertTrue(json.loads(w_res.read().decode("utf-8"))["ok"])
                self.assertEqual((Path(ws) / "hello.py").read_text(encoding="utf-8"), "print('foundry-ok')")

                exec_req = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/workspace/exec",
                    data=json.dumps({"directory": ws, "command": "python3 hello.py"}).encode("utf-8"),
                    headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                    method="POST",
                )
                with urllib.request.urlopen(exec_req, timeout=5) as e_res:
                    e_data = json.loads(e_res.read().decode("utf-8"))
                self.assertEqual(e_data["exitCode"], 0)
                self.assertIn("foundry-ok", e_data["stdout"])

                stdin_req = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/workspace/exec",
                    data=json.dumps(
                        {
                            "directory": ws,
                            "command": "python3 -c \"import sys; print('EOF' if sys.stdin.read() == '' else 'OPEN')\"",
                        }
                    ).encode("utf-8"),
                    headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                    method="POST",
                )
                with urllib.request.urlopen(stdin_req, timeout=5) as s_res:
                    s_data = json.loads(s_res.read().decode("utf-8"))
                self.assertEqual(s_data["exitCode"], 0)
                self.assertIn("EOF", s_data["stdout"])
        finally:
            proxy.shutdown()
            proxy.server_close()
            fake_ollama.shutdown()
            fake_ollama.server_close()


    def test_token_host_origin_and_html_injection(self) -> None:
        self.assertTrue(tokens_match(FOUNDRY_TOKEN))
        self.assertFalse(tokens_match("nope"))
        self.assertTrue(is_allowed_api_host("127.0.0.1:3000", 3000))
        self.assertFalse(is_allowed_api_host("evil.example", 3000))
        self.assertTrue(is_allowed_api_origin("http://localhost:3000", 3000))
        self.assertFalse(is_allowed_api_origin("https://evil.example", 3000))
        injected = inject_foundry_token("<html><head><title>Foundry</title></head></html>")
        self.assertIn(f'<meta name="foundry-token" content="{FOUNDRY_TOKEN}">', injected)

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            exec_body = json.dumps({"command": "python3 -c \"print('foundry-ok')\"", "files": {}}).encode("utf-8")

            missing = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/workspace/exec",
                data=exec_body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as missing_ctx:
                urllib.request.urlopen(missing, timeout=3)
            self.assertEqual(missing_ctx.exception.code, 401)

            wrong = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/workspace/exec",
                data=exec_body,
                headers={"Content-Type": "application/json", "X-Foundry-Token": "0" * 64},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as wrong_ctx:
                urllib.request.urlopen(wrong, timeout=3)
            self.assertEqual(wrong_ctx.exception.code, 401)

            bad_origin = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/workspace/exec",
                data=exec_body,
                headers={
                    "Content-Type": "application/json",
                    "X-Foundry-Token": FOUNDRY_TOKEN,
                    "Origin": "https://evil.example",
                },
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as origin_ctx:
                urllib.request.urlopen(bad_origin, timeout=3)
            self.assertEqual(origin_ctx.exception.code, 403)

            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            conn.putrequest("POST", "/api/workspace/exec", skip_host=True)
            conn.putheader("Host", "evil.example")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("X-Foundry-Token", FOUNDRY_TOKEN)
            conn.putheader("Content-Length", str(len(exec_body)))
            conn.endheaders()
            conn.send(exec_body)
            host_res = conn.getresponse()
            self.assertEqual(host_res.status, 403)
            host_res.read()
            conn.close()

            ok_req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/workspace/exec",
                data=exec_body,
                headers={
                    "Content-Type": "application/json",
                    "X-Foundry-Token": FOUNDRY_TOKEN,
                    "Origin": f"http://127.0.0.1:{port}",
                },
                method="POST",
            )
            with urllib.request.urlopen(ok_req, timeout=5) as ok_res:
                ok_data = json.loads(ok_res.read().decode("utf-8"))
            self.assertEqual(ok_data["exitCode"], 0)
            self.assertIn("foundry-ok", ok_data["stdout"])
        finally:
            proxy.shutdown()
            proxy.server_close()



    def test_delete_workspace_file_confinement(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "notes.txt").write_text("hello", encoding="utf-8")
            status, body = delete_workspace_file(str(root), "notes.txt")
            self.assertEqual(status, 200)
            self.assertTrue(body["ok"])
            self.assertFalse((root / "notes.txt").exists())

            outside = root.parent / "py-outside.txt"
            outside.write_text("keep-me", encoding="utf-8")
            try:
                status, body = delete_workspace_file(str(root), "../py-outside.txt")
                self.assertEqual(status, 403)
                self.assertFalse(body["ok"])
                self.assertEqual(outside.read_text(encoding="utf-8"), "keep-me")

                status, body = delete_workspace_file(str(root), str(outside))
                self.assertEqual(status, 403)
                self.assertTrue(outside.exists())
            finally:
                outside.unlink(missing_ok=True)

            status, body = delete_workspace_file(str(root), ".")
            self.assertEqual(status, 403)
            self.assertTrue(root.is_dir())

            status, body = delete_workspace_file(str(root), "missing.txt")
            self.assertEqual(status, 404)

            secret = root.parent / "py-secret.txt"
            secret.write_text("secret", encoding="utf-8")
            link = root / "escape.txt"
            link.symlink_to(secret)
            try:
                status, body = delete_workspace_file(str(root), "escape.txt")
                self.assertEqual(status, 403)
                self.assertTrue(secret.exists())
                self.assertTrue(link.exists())
            finally:
                if link.exists() or link.is_symlink():
                    link.unlink()
                secret.unlink(missing_ok=True)

    def test_workspace_delete_http_confinement(self) -> None:
        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as ws:
                notes = Path(ws) / "notes.txt"
                notes.write_text("hello", encoding="utf-8")

                def post(path: str, payload: dict) -> tuple[int, dict]:
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{port}/api/workspace/delete",
                        data=json.dumps(payload).encode("utf-8"),
                        headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                        method="POST",
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=3) as res:
                            return res.status, json.loads(res.read().decode("utf-8"))
                    except urllib.error.HTTPError as err:
                        return err.code, json.loads(err.read().decode("utf-8"))

                status, body = post("/api/workspace/delete", {"directory": ws, "path": "notes.txt"})
                self.assertEqual(status, 200)
                self.assertTrue(body["ok"])
                self.assertFalse(notes.exists())

                status, body = post("/api/workspace/delete", {"directory": ws, "path": "../x.txt"})
                self.assertEqual(status, 403)

                status, body = post("/api/workspace/delete", {"directory": ws, "path": "/etc/passwd"})
                self.assertEqual(status, 403)

                status, body = post("/api/workspace/delete", {"directory": ws, "path": "."})
                self.assertEqual(status, 403)

                status, body = post("/api/workspace/delete", {"directory": ws, "path": "missing.txt"})
                self.assertEqual(status, 404)
        finally:
            proxy.shutdown()
            proxy.server_close()

    def test_web_fetch_security_markdown_and_search_parsing(self) -> None:
        self.assertTrue(requires_foundry_token("/api/web/fetch"))
        self.assertTrue(requires_foundry_token("/api/web/search"))
        self.assertTrue(is_blocked_ip_address("127.0.0.1"))
        self.assertTrue(is_blocked_ip_address("169.254.169.254"))
        self.assertTrue(is_blocked_ip_address("::ffff:127.0.0.1"))
        self.assertFalse(is_blocked_ip_address("93.184.216.34"))

        ok, _ = validate_public_fetch_url("http://127.0.0.1:11434/api/tags", resolver=lambda _h: ["93.184.216.34"])
        self.assertFalse(ok)
        ok, _ = validate_public_fetch_url("http://localhost:3000", resolver=lambda _h: ["93.184.216.34"])
        self.assertFalse(ok)
        ok, _ = validate_public_fetch_url("https://internal.test", resolver=lambda _h: ["10.0.0.5"])
        self.assertFalse(ok)
        ok, _ = validate_public_fetch_url("https://example.com/docs", resolver=lambda _h: ["93.184.216.34"])
        self.assertTrue(ok)

        title, md = html_to_clean_markdown(
            '<html><head><title>Docs</title></head><body><h1>Hello</h1>'
            '<p><a href="/guide">Guide</a> <a href="javascript:alert(1)">Bad</a></p>'
            '<pre><code class="language-py">print(1)</code></pre><script>evil()</script></body></html>',
            "https://example.com/",
        )
        self.assertEqual(title, "Docs")
        self.assertIn("[Guide](https://example.com/guide)", md)
        self.assertNotIn("javascript:", md)
        self.assertNotIn("evil()", md)
        self.assertIn("```py\nprint(1)\n```", md)

        ddg_html = (
            '<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fpython.org%2Fdocs" '
            "class='result-link'>Python Docs</a>"
            '<td class="result-snippet">Official Python documentation.</td>'
        )
        results = parse_duckduckgo_html_results(ddg_html, 5)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["url"], "https://python.org/docs")
        self.assertEqual(results[0]["title"], "Python Docs")

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            for endpoint, payload in (
                ("/api/web/fetch", {"url": "http://127.0.0.1:11434"}),
                ("/api/web/search", {"query": "python"}),
            ):
                unauth = urllib.request.Request(
                    f"http://127.0.0.1:{port}{endpoint}",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(unauth, timeout=3)
                self.assertEqual(ctx.exception.code, 401)

            blocked_req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/web/fetch",
                data=json.dumps({"url": "http://127.0.0.1:11434"}).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as blocked_ctx:
                urllib.request.urlopen(blocked_req, timeout=3)
            self.assertEqual(blocked_ctx.exception.code, 400)
        finally:
            proxy.shutdown()
            proxy.server_close()

    def test_interleave_search_results_and_gzip_json(self) -> None:
        import gzip

        results, providers = interleave_search_results(
            [
                (
                    "mdn",
                    [
                        {"title": "MDN 1", "url": "https://developer.mozilla.org/en-US/docs/Web/", "snippet": "Web docs"},
                        {"title": "MDN 2", "url": "https://developer.mozilla.org/en-US/docs/JS", "snippet": "JS docs"},
                    ],
                ),
                (
                    "stackoverflow",
                    [
                        {"title": "Dup", "url": "https://developer.mozilla.org/en-US/docs/Web#top", "snippet": "Dup"},
                        {"title": "SO 1", "url": "https://stackoverflow.com/questions/42/test", "snippet": "Answer"},
                    ],
                ),
                (
                    "wikipedia",
                    [
                        {"title": "Wiki 1", "url": "https://en.wikipedia.org/wiki/Python", "snippet": "Lang"},
                    ],
                ),
            ],
            4,
        )
        self.assertEqual(providers, ["mdn", "stackoverflow", "wikipedia"])
        self.assertEqual([r["title"] for r in results], ["MDN 1", "SO 1", "Wiki 1", "MDN 2"])

        class GzipJsonHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                pass

            def do_GET(self) -> None:
                payload = gzip.compress(json.dumps({"items": [{"title": "ok"}]}).encode("utf-8"))
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        srv = ThreadingHTTPServer(("127.0.0.1", 0), GzipJsonHandler)
        srv_port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            ok, data = _fetch_api_json(f"http://127.0.0.1:{srv_port}/search")
            self.assertTrue(ok)
            self.assertEqual(data, {"items": [{"title": "ok"}]})
        finally:
            srv.shutdown()
            srv.server_close()

    def test_google_news_rss_and_news_detection(self) -> None:
        self.assertTrue(is_news_like_query("latest world news"))
        self.assertTrue(is_news_like_query("breaking headlines today"))
        self.assertFalse(is_news_like_query("python asyncio gather example"))

        rss_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Earlier Story - Desk</title>
            <link>https://news.google.com/rss/articles/old</link>
            <pubDate>Thu, 03 Dec 2026 09:00:00 GMT</pubDate>
            <source>Desk</source>
          </item>
          <item>
            <title>Fresh Headline &amp; Brief - Reuters</title>
            <link>https://news.google.com/rss/articles/new</link>
            <pubDate>Sat, 05 Dec 2026 21:00:00 GMT</pubDate>
            <source>Reuters</source>
          </item>
          <item>
            <title>Blocked Scheme</title>
            <link>javascript:alert(1)</link>
            <pubDate>Sat, 05 Dec 2026 22:00:00 GMT</pubDate>
          </item>
        </channel></rss>"""

        items = parse_google_news_rss(rss_xml, 5)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["title"], "Fresh Headline & Brief - Reuters")
        self.assertIn("Published: Sat, 05 Dec 2026 21:00:00 GMT", items[0]["snippet"])
        self.assertIn("Source: Reuters", items[0]["snippet"])
        self.assertEqual(items[1]["title"], "Earlier Story - Desk")

    def test_latex_compile_auth_and_validation(self) -> None:
        self.assertTrue(requires_foundry_token("/api/latex/compile"))
        empty = compile_latex_local("   ")
        self.assertFalse(empty["ok"])
        oversized = compile_latex_local("x" * (512 * 1024 + 32))
        self.assertFalse(oversized["ok"])
        self.assertIn("size limit", oversized["error"])

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            unauth = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/latex/compile",
                data=json.dumps({"source": "\\documentclass{article}\\begin{document}Hi\\end{document}"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as unauth_ctx:
                urllib.request.urlopen(unauth, timeout=3)
            self.assertEqual(unauth_ctx.exception.code, 401)

            bad_req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/latex/compile",
                data=json.dumps({"source": "   "}).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as bad_ctx:
                urllib.request.urlopen(bad_req, timeout=3)
            self.assertEqual(bad_ctx.exception.code, 400)

            ok_req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/latex/compile",
                data=json.dumps({"source": "\\documentclass{article}\\begin{document}Hi\\end{document}"}).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-Foundry-Token": FOUNDRY_TOKEN},
                method="POST",
            )
            with urllib.request.urlopen(ok_req, timeout=5) as res:
                self.assertEqual(res.status, 200)
                payload = json.loads(res.read().decode("utf-8"))
                self.assertIn("ok", payload)
                self.assertIn("available", payload)
        finally:
            proxy.shutdown()
            proxy.server_close()

    def test_bing_and_wikipedia_image_search_providers(self) -> None:
        from unittest import mock

        bing_html = (
            '<a class="iusc" m="{&quot;murl&quot;:&quot;https://images.example.org/golden.jpg&quot;,'
            '&quot;turl&quot;:&quot;https://ts2.mm.bing.net/th?id=OIP.123&quot;,'
            '&quot;purl&quot;:&quot;https://www.pets.example.org/golden&quot;,'
            '&quot;t&quot;:&quot;Golden Retriever Puppy&quot;}"></a>'
            '<a class="iusc" m="{&quot;murl&quot;:&quot;https://images.example.org/icon.svg&quot;,'
            '&quot;t&quot;:&quot;Blocked SVG&quot;}"></a>'
        )
        parsed = parse_bing_image_results(bing_html, 5)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["title"], "Golden Retriever Puppy")
        self.assertEqual(parsed[0]["imageUrl"], "https://images.example.org/golden.jpg")
        self.assertEqual(parsed[0]["provider"], "bing-images")
        self.assertIn("pets.example.org", parsed[0]["attribution"])

        # Verify _search_wikipedia_page_images properly unpacks _fetch_api_json's (ok, data) tuple
        wiki_payload = {
            "query": {
                "pages": {
                    "1": {
                        "index": 1,
                        "title": "Saturn",
                        "fullurl": "https://en.wikipedia.org/wiki/Saturn",
                        "thumbnail": {
                            "source": "https://upload.wikimedia.org/wikipedia/commons/thumb/saturn.jpg",
                            "width": 800,
                            "height": 450,
                        },
                    }
                }
            }
        }
        with mock.patch("backend._fetch_api_json", return_value=(True, wiki_payload)):
            provider, ok, imgs = _search_wikipedia_page_images("Saturn", 4)
        self.assertEqual(provider, "wikipedia-images")
        self.assertTrue(ok)
        self.assertEqual(len(imgs), 1)
        self.assertEqual(imgs[0]["title"], "Saturn")

        with (
            mock.patch("backend._search_bing_images", return_value=("bing-images", True, parsed)),
            mock.patch("backend._search_wikipedia_page_images", return_value=("wikipedia-images", True, imgs)),
            mock.patch("backend._search_wikimedia_commons_images", return_value=("wikimedia-commons", True, [])),
            mock.patch("backend._search_openverse_images", return_value=("openverse", False, [])),
        ):
            res = search_web_images_free("golden retriever", 4)
        self.assertTrue(res["ok"])
        self.assertEqual(res["provider"], "bing-images+wikipedia-images")
        self.assertEqual(len(res["images"]), 2)
        self.assertEqual(res["images"][0]["provider"], "bing-images")
        self.assertEqual(res["images"][1]["provider"], "wikipedia-images")

    def test_sqlite_persistence_fts_openai_base_and_tls_errors(self) -> None:
        import ssl
        from backend import FoundrySqliteStore, _format_tls_or_network_error, normalize_openai_base

        self.assertEqual(normalize_openai_base("https://openrouter.ai/api/v1/"), "https://openrouter.ai/api/v1")
        self.assertIsNone(normalize_openai_base("http://169.254.169.254/latest"))
        self.assertIsNone(normalize_openai_base("http://user:pass@127.0.0.1:1234/v1"))

        ssl_err = ssl.SSLCertVerificationError("certificate verify failed: unable to get local issuer certificate")
        formatted, is_tls, _is_retryable = _format_tls_or_network_error(ssl_err, "https://example.com")
        self.assertTrue(is_tls)
        self.assertIn("TLS/SSL certificate error", formatted)

        store = FoundrySqliteStore(":memory:")
        try:
            store.save_sessions(
                [
                    {
                        "id": "s1",
                        "title": "Foundry SQLite Store",
                        "updatedAt": 1700000000000,
                        "files": {"app.py": {"language": "python", "content": "print('ok')", "updatedAt": 1700000000000}},
                        "messages": [
                            {
                                "id": "m1",
                                "role": "user",
                                "content": "Index conversation history with FTS5 full-text search",
                                "createdAt": 1700000000000,
                            }
                        ],
                    }
                ]
            )
            store.save_kv("foundry_theme_v1", "dark")
            state = store.get_full_state()
            self.assertEqual(state["engine"], "sqlite")
            self.assertEqual(len(state["sessions"]), 1)
            self.assertEqual(state["kv"]["foundry_theme_v1"], "dark")
            hits = store.search_history("FTS5 search")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["sessionId"], "s1")
        finally:
            store.close()

    def test_voice_helpers_and_proxy_routes(self) -> None:
        from unittest import mock
        from backend import (
            is_voice_api_key_allowed_for_target,
            normalize_safe_voice_base,
            sanitize_stt_language_param,
        )

        # Helper checks
        self.assertIsNone(sanitize_stt_language_param("auto"))
        self.assertIsNone(sanitize_stt_language_param(""))
        self.assertIsNone(sanitize_stt_language_param("../en"))
        self.assertIsNone(sanitize_stt_language_param("english"))
        self.assertEqual(sanitize_stt_language_param("es-ES"), "es")
        self.assertEqual(sanitize_stt_language_param("en_US"), "en")
        self.assertEqual(sanitize_stt_language_param("ja"), "ja")

        self.assertIsNone(normalize_safe_voice_base(""))
        self.assertIsNone(normalize_safe_voice_base(None))
        self.assertIsNone(normalize_safe_voice_base("file:///etc/passwd"))
        self.assertIsNone(normalize_safe_voice_base("http://169.254.169.254/v1"))
        self.assertIsNone(normalize_safe_voice_base("http://user:pass@127.0.0.1:11434/v1"))
        self.assertEqual(
            normalize_safe_voice_base("http://127.0.0.1:11434/v1/"),
            "http://127.0.0.1:11434/v1",
        )

        self.assertTrue(is_voice_api_key_allowed_for_target("http://127.0.0.1:11434/v1", {}))
        self.assertTrue(is_voice_api_key_allowed_for_target("http://localhost:8880/v1", {}))
        self.assertTrue(is_voice_api_key_allowed_for_target("http://tts.localhost:8880/v1", {}))
        self.assertTrue(is_voice_api_key_allowed_for_target("http://[::1]:8880/v1", {}))
        self.assertFalse(is_voice_api_key_allowed_for_target("https://voice.example.com/v1", {}))
        self.assertTrue(
            is_voice_api_key_allowed_for_target(
                "https://voice.example.com/v1",
                {"LOCAL_VOICE_ALLOWED_HOSTS": "voice.example.com"},
            )
        )
        self.assertTrue(
            is_voice_api_key_allowed_for_target(
                "http://192.168.1.50:8880/v1",
                {"LOCAL_VOICE_ALLOWED_HOSTS": "http://192.168.1.50:8880"},
            )
        )
        self.assertFalse(
            is_voice_api_key_allowed_for_target(
                "http://192.168.1.51:8880/v1",
                {"LOCAL_VOICE_ALLOWED_HOSTS": "http://192.168.1.50:8880"},
            )
        )

        captured: dict[str, object] = {}
        mode = {"tags_only": False, "tags_models": [{"name": "qwen2.5:7b"}], "tts_oversize": False}

        class FakeVoiceHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                pass

            def do_GET(self) -> None:
                captured["last_auth"] = self.headers.get("Authorization")
                if self.path == "/v1/models" and not mode["tags_only"]:
                    data = json.dumps({"data": [{"id": "lfm3-audio"}]}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                elif self.path == "/v1/audio/voices" and not mode["tags_only"]:
                    data = json.dumps({"voices": ["default", "Zoey"]}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                elif self.path == "/api/tags":
                    data = json.dumps({"models": mode["tags_models"]}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_response(404)
                    self.end_headers()

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b""
                captured["last_auth"] = self.headers.get("Authorization")
                if self.path == "/v1/audio/speech":
                    captured["tts_payload"] = json.loads(raw.decode("utf-8"))
                    if mode["tts_oversize"]:
                        self.send_response(200)
                        self.send_header("Content-Type", "audio/wav")
                        self.send_header("Content-Length", str(30 * 1024 * 1024))
                        self.end_headers()
                        return
                    audio = b"RIFFdemoWAVEfmt "
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(audio)))
                    self.end_headers()
                    self.wfile.write(audio)
                elif self.path == "/v1/audio/transcriptions":
                    captured["stt_content_type"] = self.headers.get("Content-Type")
                    captured["stt_body"] = raw
                    resp = json.dumps({"text": "hello from fake stt"}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(resp)))
                    self.end_headers()
                    self.wfile.write(resp)
                else:
                    self.send_response(404)
                    self.end_headers()

        fake_voice = ThreadingHTTPServer(("127.0.0.1", 0), FakeVoiceHandler)
        voice_port = fake_voice.server_address[1]
        threading.Thread(target=fake_voice.serve_forever, daemon=True).start()

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), FoundryHandler)
        proxy_port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()

        try:
            with mock.patch.dict("os.environ", {"LOCAL_VOICE_API_KEY": "secret-local-key"}):
                # Health: 401 without token
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(
                        f"http://127.0.0.1:{proxy_port}/api/voice/health?url=http://127.0.0.1:{voice_port}/v1",
                        timeout=3,
                    )
                self.assertEqual(ctx.exception.code, 401)

                # Health: 400 on SSRF URL
                req_ssrf = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/health",
                    headers={
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-url": "http://169.254.169.254/latest/v1",
                    },
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_ssrf, timeout=3)
                self.assertEqual(ctx.exception.code, 400)

                # Health: OpenAI /models + /audio/voices
                req_health = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/health",
                    headers={
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-url": f"http://127.0.0.1:{voice_port}/v1",
                    },
                )
                with urllib.request.urlopen(req_health, timeout=3) as res:
                    data = json.loads(res.read().decode("utf-8"))
                self.assertTrue(data["ok"])
                self.assertEqual(data["models"], ["lfm3-audio"])
                self.assertEqual(data["voices"], ["default", "Zoey"])
                self.assertTrue(data["hasVoiceModels"])
                self.assertEqual(captured.get("last_auth"), "Bearer secret-local-key")

                # Health: Ollama /api/tags fallback with warning when no voice models
                mode["tags_only"] = True
                mode["tags_models"] = [{"name": "qwen2.5:7b"}]
                with urllib.request.urlopen(req_health, timeout=3) as res:
                    data_warn = json.loads(res.read().decode("utf-8"))
                self.assertTrue(data_warn["ok"])
                self.assertFalse(data_warn["hasVoiceModels"])
                self.assertIn("lfm3-audio", data_warn.get("warning", ""))

                # Health: Ollama /api/tags detects lfm3-audio
                mode["tags_models"] = [{"name": "lfm3-audio:latest"}]
                with urllib.request.urlopen(req_health, timeout=3) as res:
                    data_lfm = json.loads(res.read().decode("utf-8"))
                self.assertTrue(data_lfm["ok"])
                self.assertTrue(data_lfm["hasVoiceModels"])
                self.assertNotIn("warning", data_lfm)
                mode["tags_only"] = False

                # TTS: 400 on empty input
                req_tts_empty = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/tts",
                    data=json.dumps({"input": "   "}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-url": f"http://127.0.0.1:{voice_port}/v1",
                    },
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_tts_empty, timeout=3)
                self.assertEqual(ctx.exception.code, 400)

                # TTS: 400 on > 4096 chars
                req_tts_big = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/tts",
                    data=json.dumps({"input": "a" * 4097}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-url": f"http://127.0.0.1:{voice_port}/v1",
                    },
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_tts_big, timeout=3)
                self.assertEqual(ctx.exception.code, 400)

                # TTS: streams audio & clamps speed
                req_tts = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/tts",
                    data=json.dumps(
                        {
                            "model": "lfm3-audio",
                            "voice": "default",
                            "input": "Hello from Foundry",
                            "response_format": "wav",
                            "speed": 9.0,
                        }
                    ).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-url": f"http://127.0.0.1:{voice_port}/v1",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req_tts, timeout=3) as res:
                    audio_bytes = res.read()
                    self.assertEqual(res.headers.get("Content-Type"), "audio/wav")
                    self.assertEqual(res.headers.get("Cache-Control"), "no-store")
                self.assertEqual(audio_bytes, b"RIFFdemoWAVEfmt ")
                self.assertEqual(captured["tts_payload"]["model"], "lfm3-audio")
                self.assertEqual(captured["tts_payload"]["speed"], 2.0)

                # TTS: 502 on oversize Content-Length
                mode["tts_oversize"] = True
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_tts, timeout=3)
                self.assertEqual(ctx.exception.code, 502)
                mode["tts_oversize"] = False

                # STT: binary audio multipart with sanitized language
                req_stt_bin = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/stt",
                    data=b"FAKEWEBMBYTES",
                    headers={
                        "Content-Type": "audio/webm",
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-stt-url": f"http://127.0.0.1:{voice_port}/v1",
                        "x-voice-stt-mime": "audio/webm;codecs=opus",
                        "x-voice-stt-model": "lfm3-audio",
                        "x-voice-stt-language": "es-ES",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req_stt_bin, timeout=3) as res:
                    stt_data = json.loads(res.read().decode("utf-8"))
                self.assertTrue(stt_data["ok"])
                self.assertEqual(stt_data["text"], "hello from fake stt")
                stt_body = captured["stt_body"]
                self.assertIn(b'name="language"\r\n\r\nes\r\n', stt_body)
                self.assertIn(b'name="model"\r\n\r\nlfm3-audio\r\n', stt_body)
                self.assertIn(b"FAKEWEBMBYTES", stt_body)

                # STT: JSON audioBase64 omits 'auto' language
                import base64
                req_stt_json = urllib.request.Request(
                    f"http://127.0.0.1:{proxy_port}/api/voice/stt",
                    data=json.dumps(
                        {
                            "audioBase64": base64.b64encode(b"WAVDATA").decode("ascii"),
                            "mimeType": "audio/wav",
                            "model": "whisper-1",
                            "language": "auto",
                        }
                    ).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-Foundry-Token": FOUNDRY_TOKEN,
                        "x-voice-stt-url": f"http://127.0.0.1:{voice_port}/v1",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req_stt_json, timeout=3) as res:
                    stt_json_data = json.loads(res.read().decode("utf-8"))
                self.assertTrue(stt_json_data["ok"])
                self.assertNotIn(b'name="language"', captured["stt_body"])
                self.assertIn(b'filename="speech.wav"', captured["stt_body"])
                self.assertIn(b"WAVDATA", captured["stt_body"])
        finally:
            proxy.shutdown()
            proxy.server_close()
            fake_voice.shutdown()
            fake_voice.server_close()


if __name__ == "__main__":
    unittest.main()
