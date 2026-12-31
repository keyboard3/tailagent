"""Serve TailAgent stdio requests via the local Antigravity App sidecar."""
import fcntl
import json
import os
from pathlib import Path
import socket
import stat
import sys
import time

BASE = Path.home() / ".gemini/config/sidecars/tailagent-desktop"
MAX_REQUEST = 512 * 1024
MAX_RESPONSE = 32 * 1024 * 1024


def endpoint():
    info = BASE.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("Private sidecar directory required")
    return str(BASE / "relay.sock")


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"


def receive(conn, limit):
    with conn.makefile("rb") as stream:
        line = stream.readline(limit + 1)
    if len(line) > limit or not line.endswith(b"\n"):
        raise ValueError("Invalid frame")
    return json.loads(line)


def dispatch(history, packet):
    method = packet["method"]
    params = packet["params"]
    # A queued command must never run later when the caller has timed out.
    if not 0 <= time.time() - packet["started"] <= 4:
        raise TimeoutError()
    if method == "initialize":
        return {"protocolVersion": 1}
    if method not in ("catalog", "open", "read", "send") or not isinstance(params, dict):
        raise ValueError("Unsupported operation")
    return history.request(method, params)


def serve(history):
    # Serialize the revision check and admission, including across app restarts.
    with open("relay.lock", "a") as lock, socket.socket(socket.AF_UNIX) as listener:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        address = endpoint()
        if os.path.lexists(address):
            if not stat.S_ISSOCK(os.lstat(address).st_mode):
                raise PermissionError("Unexpected endpoint")
            os.unlink(address)
        listener.bind(address)
        listener.listen(8)
        while True:
            conn, _ = listener.accept()
            with conn:
                conn.settimeout(3)
                try:
                    packet = receive(conn, MAX_REQUEST)
                    response = encode({"result": dispatch(history, packet)})
                    if len(response) > MAX_RESPONSE:
                        raise ValueError("Oversize response")
                    conn.sendall(response)
                except Exception:
                    # Do not expose prompt, exception text, local paths or service credentials.
                    continue


def relay(request):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(25)
        conn.connect(endpoint())
        conn.sendall(encode({"started": time.time(), "method": request["method"],
                             "params": request.get("params", {})}))
        return receive(conn, MAX_RESPONSE)["result"]


def main():
    for line in sys.stdin.buffer:
        request = json.loads(line)
        if "id" not in request:
            continue
        reply = {"id": request["id"], "jsonrpc": "2.0"}
        try:
            reply["result"] = relay(request)
        except Exception:
            reply["error"] = {"code": -32001, "message": "Desktop request unavailable"}
        sys.stdout.buffer.write(encode(reply))
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    if sys.argv[1:] == ["--sidecar"]:
        os.umask(0o077)
        endpoint()
        sys.path.insert(0, str(BASE))
        from agy_history import History
        from agy_stream import Streams
        root = Path.home() / ".gemini/antigravity"
        data = root / "sidecar_data/tailagent-desktop/data"
        data.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chdir(data)
        streams = Streams()
        try:
            serve(History(root, streams))
        finally:
            streams.close()
    else:
        main()
