"""Local-only static server for the fleet-review in-browser harness (stdlib only, no network access needed).

Run:  python -I tests/harness/serve.py [--port 8765]      then open  http://127.0.0.1:8765/
It binds 127.0.0.1 only, serves a fixed whitelist of paths (not the whole repository) and sends a CSP that forbids
any request to another origin, so a stray CDN URL fails loudly instead of silently loading.

  /                       -> tests/harness/index.html
  /harness/<file>         -> tests/harness/<file>
  /fixtures/<file>        -> tests/fixtures/<file>               (de-identified synthetic payload)
  /page/fleet_center.js   -> the REAL desk page script
  /assets/fleet_bridge/*  -> src/apps/fleet_bridge/fleet_bridge/public/*   (the real modules, css and vendored Tabulator)
"""
import argparse
import mimetypes
import posixpath
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

REPO = Path(__file__).resolve().parents[2]
APP = REPO / "src" / "apps" / "fleet_bridge" / "fleet_bridge"
ROUTES = [
    ("/harness/", REPO / "tests" / "harness"),
    ("/fixtures/", REPO / "tests" / "fixtures"),
    ("/assets/fleet_bridge/", APP / "public"),
]
EXACT = {
    "/": REPO / "tests" / "harness" / "index.html",
    "/page/fleet_center.js": APP / "fleet_bridge" / "page" / "fleet_center" / "fleet_center.js",
}
TYPES = {".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
         ".html": "text/html; charset=utf-8", ".md": "text/plain; charset=utf-8"}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; "
       "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def resolve(url_path):
    """Map a URL path to a file under a whitelisted directory, or None."""
    path = posixpath.normpath(unquote(urlsplit(url_path).path))
    if not path.startswith("/") or "\\" in path or "\x00" in path:
        return None
    if path in EXACT:
        return EXACT[path] if EXACT[path].is_file() else None
    for prefix, base in ROUTES:
        if path.startswith(prefix):
            candidate = (base / path[len(prefix):]).resolve()
            try:
                candidate.relative_to(base.resolve())
            except ValueError:
                return None
            return candidate if candidate.is_file() else None
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = "FleetReviewHarness/1"
    protocol_version = "HTTP/1.1"

    def _allowed_host(self):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in ("127.0.0.1", "localhost", "::1")   # blocks DNS-rebinding style access

    def _send(self, code, body=b"", ctype="text/plain; charset=utf-8", head=False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Connection", "close")
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _serve(self, head):
        if not self._allowed_host():
            return self._send(403, b"forbidden host", head=head)
        target = resolve(self.path)
        if target is None:
            return self._send(404, b"not found", head=head)
        ctype = TYPES.get(target.suffix) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        self._send(200, target.read_bytes(), ctype, head)

    def do_GET(self):
        self._serve(False)

    def do_HEAD(self):
        self._serve(True)

    def _deny(self):
        self._send(405, b"read-only server")

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _deny

    def log_message(self, fmt, *args):
        sys.stderr.write("[harness] " + (fmt % args) + "\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args(argv)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"fleet-review harness on http://127.0.0.1:{args.port}/  (Ctrl+C to stop)", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
