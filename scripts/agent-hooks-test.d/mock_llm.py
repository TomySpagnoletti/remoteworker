import json, os, re, sys, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CLAUDE_MODEL = sys.argv[2]
OPENAI_MODEL = sys.argv[3]
LOG = open("/tmp/mock_llm.log", "a", buffering=1)
INSTRUCTIONS = "agent-browser --cdp 9222"
USER_MEMORY = "user-memory-marker-7f3a"


def directive(text):
    if not isinstance(text, str):
        return None
    if text.startswith("sleep:"):
        return {"sleep": float(text[6:])}
    at = text.find("tool:{")
    return json.JSONDecoder().raw_decode(text, at + 5)[0] if at >= 0 else None


def last_claude_directive(request):
    blocks = []
    for message in reversed(request.get("messages") or []):
        if message.get("role") == "assistant":
            break
        content = message.get("content")
        blocks += [{"type": "text", "text": content}] if isinstance(content, str) else content or []
    if any(block.get("type") == "tool_result" for block in blocks):
        return None
    return next((d for d in (directive((block.get("text") or "").strip()) for block in blocks) if d), None)


def last_openai_directive(request):
    items = request.get("input") or []
    if not items or items[-1].get("type", "message") != "message" or items[-1].get("role") != "user":
        return None
    found = [directive(c.get("text", "").strip()) for c in items[-1].get("content", []) if c.get("type") == "input_text"]
    return next((d for d in found if d), None)


def sse(handler, event, data):
    handler.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
    handler.wfile.flush()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        LOG.write(f"{self.command} {self.path}\n")

    def start_stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

    def do_GET(self):
        body = json.dumps({"data": [], "models": []}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        request = json.loads(self.rfile.read(length) or b"{}")
        if (self.path.startswith("/v1/messages?") or self.path == "/v1/messages" or self.path.startswith("/v1/responses")) and os.path.exists("/tmp/mock-delay"):
            time.sleep(float(open("/tmp/mock-delay").read()))
        LOG.write(f"POST {self.path} model={request.get('model')} stream={request.get('stream')} call={(re.findall(r'call-[0-9a-f]{8}', json.dumps(request)) or ['-'])[-1]} instructions={INSTRUCTIONS in json.dumps(request)} user_memory={json.dumps(request).count(USER_MEMORY)}\n")
        if self.path.startswith("/v1/messages/count_tokens"):
            return self.json({"input_tokens": 1000})
        calls = re.findall(r"call-[0-9a-f]{8}", json.dumps(request))
        if self.path.startswith(("/v1/messages", "/v1/responses")) and request.get("stream") and calls:
            open(f"/tmp/mock-messages-{calls[-1]}.json", "w").write(json.dumps(request))
        if self.path.startswith("/v1/messages"):
            return self.anthropic(request)
        if self.path.startswith("/v1/responses"):
            return self.openai(request)
        self.json({"error": "not mocked"}, 404)

    def json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def anthropic(self, request):
        if os.path.exists("/tmp/mock-fail"):
            return self.json({"type": "error", "error": {"type": "invalid_request_error", "message": "mock terminal failure"}}, 400)
        usage = {"input_tokens": 12, "cache_creation_input_tokens": 3000, "cache_read_input_tokens": 20000, "cache_creation": {"ephemeral_5m_input_tokens": 0, "ephemeral_1h_input_tokens": 3000}, "output_tokens": 1}
        message = {"id": f"msg_{uuid.uuid4().hex}", "type": "message", "role": "assistant", "model": CLAUDE_MODEL, "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage}
        text = "mock telemetry reply"
        tool = last_claude_directive(request)
        if tool and "sleep" in tool:
            time.sleep(tool.pop("sleep"))
            tool = None
        if tool and request.get("stream"):
            message["stop_reason"] = None
            self.start_stream()
            sse(self, "message_start", {"type": "message_start", "message": message})
            sse(self, "content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": f"toolu_{uuid.uuid4().hex[:24]}", "name": tool["name"], "input": {}}})
            sse(self, "content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": json.dumps(tool["input"])}})
            sse(self, "content_block_stop", {"type": "content_block_stop", "index": 0})
            sse(self, "message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None}, "usage": {"output_tokens": 40}})
            sse(self, "message_stop", {"type": "message_stop"})
            self.close_connection = True
            return
        if not request.get("stream"):
            message.update(content=[{"type": "text", "text": text}], stop_reason="end_turn", usage={**usage, "output_tokens": 40})
            return self.json(message)
        self.start_stream()
        sse(self, "message_start", {"type": "message_start", "message": message})
        sse(self, "content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})
        sse(self, "content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}})
        sse(self, "content_block_stop", {"type": "content_block_stop", "index": 0})
        sse(self, "message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 40}})
        sse(self, "message_stop", {"type": "message_stop"})
        self.close_connection = True

    def openai(self, request):
        rid = f"resp_{uuid.uuid4().hex}"
        mid = f"msg_{uuid.uuid4().hex}"
        text = "mock telemetry reply"
        tool = last_openai_directive(request)
        if tool:
            call = {"id": f"fc_{uuid.uuid4().hex}", "status": "completed", "call_id": f"call_{uuid.uuid4().hex[:24]}", "name": tool["name"]}
            item = {**call, "type": "custom_tool_call", "input": tool["input"]} if isinstance(tool["input"], str) else {**call, "type": "function_call", "arguments": json.dumps(tool["input"])}
        else:
            item = {"id": mid, "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": text, "annotations": []}]}
        base = {"id": rid, "object": "response", "created_at": int(time.time()), "model": OPENAI_MODEL, "status": "in_progress", "output": []}
        self.start_stream()
        sse(self, "response.created", {"type": "response.created", "response": base})
        if not tool:
            sse(self, "response.output_item.added", {"type": "response.output_item.added", "output_index": 0, "item": {**item, "status": "in_progress", "content": []}})
            sse(self, "response.output_text.delta", {"type": "response.output_text.delta", "item_id": mid, "output_index": 0, "content_index": 0, "delta": text})
        sse(self, "response.output_item.done", {"type": "response.output_item.done", "output_index": 0, "item": item})
        usage = {"input_tokens": 21000, "input_tokens_details": {"cached_tokens": 20000}, "output_tokens": 40, "output_tokens_details": {"reasoning_tokens": 10}, "total_tokens": 21040}
        sse(self, "response.completed", {"type": "response.completed", "response": {**base, "status": "completed", "output": [item], "usage": usage}})
        self.close_connection = True


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
