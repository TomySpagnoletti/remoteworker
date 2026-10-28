import http.server
import pathlib
import ssl
import sys
import urllib.parse

address, port, cert, key, client_cert, existing = sys.argv[1:]
PREFIX = "/1.0/instances/"


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        name = url.path[len(PREFIX):]
        if not url.path.startswith(PREFIX) or not name or "/" in name or url.query != "project=projects":
            status = 400
        else:
            status = 200 if name in pathlib.Path(existing).read_text().split() else 404
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(cert, key)
context.load_verify_locations(client_cert)
context.verify_mode = ssl.CERT_REQUIRED
server = http.server.ThreadingHTTPServer((address, int(port)), Handler)
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
