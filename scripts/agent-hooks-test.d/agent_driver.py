import json, os, subprocess, sys, threading, time

kind = sys.argv[1]
out = open(f"/tmp/{kind}-driver.out", "a", buffering=1)
mock = ["-c", "model_provider=mock", "-c", 'model_providers.mock={name="mock",base_url="http://127.0.0.1:18080/v1",env_key="MOCK_KEY",wire_api="responses"}', "-c", "model=gpt-6-sol"]
if kind == "claude":
    command = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "claude-sonnet-5-5", "--permission-mode", "bypassPermissions"]
else:
    command = ["codex", "app-server", "-c", 'mcp_servers.tmcp={command="python3",args=["/home/dev/tmcp.py"]}'] + mock
proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
state = {"thread": None, "turn": None, "next": 10}


def reader():
    for line in proc.stdout:
        out.write(line)
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if kind == "codex":
            if message.get("id") == 2:
                state["thread"] = message["result"]["thread"]["id"]
            if message.get("method") == "turn/started":
                state["turn"] = message["params"]["turn"]["id"]


threading.Thread(target=reader, daemon=True).start()


def send(message):
    proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.flush()


if kind == "codex":
    send({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "t-driver", "version": "1"}}})
    send({"method": "initialized"})
    params = {"cwd": os.path.expanduser("~"), "approvalPolicy": "never", "sandbox": "danger-full-access"}
    if os.environ.get("DRIVER_DEVELOPER_INSTRUCTIONS"):
        params["developerInstructions"] = os.environ["DRIVER_DEVELOPER_INSTRUCTIONS"]
    send({"id": 2, "method": "thread/start", "params": params})
while proc.poll() is None:
    for action in ("send", "interrupt"):
        path = f"/tmp/{kind}-{action}"
        if not os.path.exists(path):
            continue
        prompt = open(path).read().strip() or "Say hello"
        os.remove(path)
        state["next"] += 1
        if kind == "claude":
            send({"type": "user", "message": {"role": "user", "content": prompt}})
        elif action == "send":
            send({"id": state["next"], "method": "turn/start", "params": {"threadId": state["thread"], "input": [{"type": "text", "text": prompt}]}})
        else:
            send({"id": state["next"], "method": "turn/interrupt", "params": {"threadId": state["thread"], "turnId": state["turn"]}})
    time.sleep(0.5)
