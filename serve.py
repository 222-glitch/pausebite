"""PauseBite local server.

Serves the app directory with `Cache-Control: no-cache` so browsers always
revalidate — without this, Chrome heuristically caches the ES modules and can
keep running stale code after an edit (the service worker only controls loads
AFTER its first install). Usage: python serve.py [port]  (or PORT env var).
"""
import http.server
import os
import sys

PORT = int(os.environ.get("PORT") or (sys.argv[1] if len(sys.argv) > 1 else 8890))
DIR = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIR, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"PauseBite serving on http://127.0.0.1:{PORT}  (Ctrl+C to stop)", flush=True)
    server.serve_forever()
