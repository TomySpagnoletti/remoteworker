import json, urllib.error, urllib.parse, urllib.request

API = "http://127.0.0.1:8080"
ENV = "/opt/worker/signoz/.env"


class ApiError(Exception):
    pass


def request(path, data=None, token=None, method=None, timeout=60):
    headers = {"Content-Type": "application/json"} if data is not None else {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    method = method or ("POST" if data is not None else "GET")
    req = urllib.request.Request(API + path, data=None if data is None else json.dumps(data).encode(), headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            body = response.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        raise ApiError(f"{method} {path}: HTTP {error.code} {error.read()[:500].decode(errors='replace')}") from None


class Client:
    def __init__(self):
        values = dict(line.rstrip("\n").split("=", 1) for line in open(ENV) if "=" in line)
        email, password = values["SIGNOZ_ADMIN_EMAIL"], values["SIGNOZ_ADMIN_PASSWORD"]
        org = request(f"/api/v2/sessions/context?email={urllib.parse.quote(email)}")["data"]["orgs"][0]["id"]
        self.token = request("/api/v2/sessions/email_password", {"email": email, "password": password, "orgId": org})["data"]["accessToken"]

    def call(self, path, data=None, method=None, timeout=60):
        return request(path, data, self.token, method, timeout)
