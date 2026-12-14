"""Read-only interface demo. Uses only the Python standard library and local static files."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
STATIC = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css")}
MODELS = [dict(m, received=0, verified=False)
          for name in ("h3", "tela", "p1")
          for m in json.loads((ROOT / "models/manifests" / (name + ".json")).read_text("utf-8-sig"))]
STATE = dict(comfy=False, ffmpeg=False, models=MODELS, presets={}, takes=[], jobs=[],
             routes={}, tested=[], timings={}, hot=[], telaTimes={}, gpu={},
             runtime=dict(torch="只读预览", reserve=3, nextReserve=3, free=0, total=0))
HOST, PORT = "127.0.0.1", 8199

class Preview(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.headers.get("Host") != f"{HOST}:{PORT}":
            return self.send_error(403)
        path = urlsplit(self.path).path
        if path == "/api/state":
            body, mime = json.dumps(STATE).encode(), "application/json"
        elif path in STATIC:
            name, mime = STATIC[path]
            body = (ROOT / "studio43" / name).read_bytes()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

if __name__ == "__main__":
    with ThreadingHTTPServer((HOST, PORT), Preview) as server:
        print(f"Read-only preview http://{HOST}:{PORT}/   Ctrl+C to exit", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
