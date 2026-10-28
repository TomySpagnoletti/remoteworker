import http.server, socketserver, sys, time

sock, config_path, posted_path, delay = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        time.sleep(delay)
        body = open(config_path, "rb").read()
        self.send_response(200)
        self.send_header("Etag", '"e1"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get("If-Match") != '"e1"':
            self.send_response(412)
            self.end_headers()
            return
        open(posted_path, "wb").write(data)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args):
        pass


class Server(socketserver.UnixStreamServer):
    def get_request(self):
        request, _ = super().get_request()
        return request, ("localapi", 0)


Server(sock, Handler).serve_forever()
