"""Loopback Swagger UI for the local finance Gateway. Python 3 standard library."""
import argparse
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from pathlib import Path

ROUTES = {
    "DELETE": {"/api/budgets"},
    "GET": {"/ready", "/ping", "/api/transactions", "/api/budgets",
            "/api/reports/summary", "/api/transactions/export.csv"},
    "POST": {"/auth/login", "/auth/register", "/api/transactions", "/api/budgets",
             "/api/transactions/bulk", "/api/transactions/import.csv"},
}
FILES = {
    "/docs/": ("assets/index.html", "text/html; charset=utf-8"),
    "/docs/swagger-ui.css": ("assets/swagger-ui.css", "text/css; charset=utf-8"),
    "/docs/swagger-ui-bundle.js": ("assets/swagger-ui-bundle.js", "application/javascript"),
    "/openapi.yaml": ("../../docs/openapi.yaml", "application/yaml; charset=utf-8"),
}
def main():
    parser = argparse.ArgumentParser(description="Swagger UI для локального Gateway.")
    parser.add_argument("--port", type=int, default=8090, help="порт Swagger UI")
    parser.add_argument("--gateway-port", type=int, default=8088, help="порт Gateway в WSL")
    args = parser.parse_args()
    if not all(1 <= n <= 65535 for n in (args.port, args.gateway_port)) or args.port == args.gateway_port:
        parser.error("Нужны два разных порта от 1 до 65535.")
    root = Path(__file__).resolve().parent
    assets = {url: ((root / name).read_bytes(), mime) for url, (name, mime) in FILES.items()}
    hosts = {"127.0.0.1:" + str(args.port), "localhost:" + str(args.port)}
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *values):
            pass
        def reply(self, status, body, mime, extra=()):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            for key, value in extra:
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)
        def problem(self, status, message):
            self.reply(status, json.dumps({"error":message}, ensure_ascii=False).encode(), "application/json; charset=utf-8")
        def handle_route(self):
            if self.headers.get("Host", "").lower() not in hosts:
                return self.problem(403, "Use a loopback URL")
            if self.headers.get("Origin") and self.headers["Origin"] not in {"http://" + h for h in hosts}:
                return self.problem(403, "Only local Swagger UI is allowed")
            path = self.path.partition("?")[0]
            if self.command == "GET" and path in ("/", "/docs"):
                return self.reply(302, b"", "text/plain", [("Location","/docs/")])
            if self.command == "GET" and path in assets:
                data, mime = assets[path]
                return self.reply(200, data, mime)
            if path not in ROUTES.get(self.command, set()) and not (self.command == "DELETE" and re.fullmatch(r"/api/transactions/[0-9]+", path)):
                return self.problem(404, "Unknown demo route")
            if self.headers.get("Transfer-Encoding"):
                return self.problem(400, "Content-Length required for uploads")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return self.problem(400, "Invalid Content-Length")
            if not 0 <= length <= 2 * 1024 * 1024:
                return self.problem(413, "Maximum request size is 2 MiB")
            body = self.rfile.read(length) if length else None
            headers = {k:self.headers[k] for k in ("Authorization", "Content-Type", "Accept") if k in self.headers}
            conn = http.client.HTTPConnection("127.0.0.1", args.gateway_port, timeout=15)
            try:
                conn.request(self.command, self.path, body=body, headers=headers)
                res = conn.getresponse()
                status = res.status
                mime = res.getheader("Content-Type") or "application/octet-stream"
                extra = [(k,v) for k,v in res.getheaders() if k.lower() in ("content-disposition", "allow")]
                payload = res.read()
            except (OSError, http.client.HTTPException):
                return self.problem(502, "Не удалось получить ответ от локального Gateway на порту %d." % args.gateway_port)
            finally:
                conn.close()
            self.reply(status, payload, mime, extra)
        do_GET = handle_route
        do_POST = handle_route
        do_DELETE = handle_route
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError as exc:
        parser.exit(1, "Не удалось открыть порт %d (%s). Попробуйте --port 8091.\n" % (args.port,exc))
    print("Swagger UI: http://127.0.0.1:%d/docs/\nGateway: http://127.0.0.1:%d\nОстановка: Ctrl+C" % (args.port,args.gateway_port), flush=True)
    with httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
if __name__ == "__main__":
    main()
