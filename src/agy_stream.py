"""Bounded read-only subscriptions to the App's local language server."""
from contextlib import closing
from copy import deepcopy
import http.client
import json
import os
import re
import socket
import struct
import threading
from time import monotonic

from agy_projection import Projection, model_code

METHOD = "/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates"
CONTENT = "application/connect+json"
HEADER = struct.Struct(">BI")
MAX_STREAMS = 4
LEASE = 45
TIMEOUT = 75
EVICT_AFTER = 6
RETRY = .5


def endpoint():
    address = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "")
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    match = re.fullmatch(r"(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})", address)
    if not token or not match or not 0 < int(match[2]) <= 65535:
        raise ValueError("Missing local endpoint")
    # Never resolve a hostname, follow redirects or use a proxy.
    return "::1" if match[1] == "[::1]" else "127.0.0.1", int(match[2]), token


def model_labels():
    # This directory includes historical variants. It never authorizes a send.
    host, port, token = endpoint()
    with closing(http.client.HTTPConnection(host, port, timeout=3)) as conn:
        conn.request("POST", "/exa.language_server_pb.LanguageServerService/GetAvailableModels",
                     body=b"{}", headers={"Content-Type": "application/json",
                                          "Connect-Protocol-Version": "1", "X-Codeium-Csrf-Token": token})
        with closing(conn.getresponse()) as response:
            if response.status != 200:
                return {}
            raw = response.read(4_000_001)
            if len(raw) > 4_000_000:
                return {}
            rows = json.loads(raw)["response"]["models"]
    labels = {}
    for model_id, item in rows.items():
        if not isinstance(item, dict):
            continue
        code = model_code(item.get("model"))
        name = item.get("displayName")
        if not code or not isinstance(name, str) or not name.isprintable() or not 0 < len(name.strip()) <= 160:
            continue
        name = name.strip()
        if re.search(r"placeholder|^model_|^\d+$|^(unknown|unspecified|default)$", name, re.I):
            continue
        labels.setdefault(code, []).append((model_id, name))
    # Two variants may share a display name. Never derive an ID from it.
    catalog = {}
    for code, variants in labels.items():
        if len({name for _, name in variants}) != 1:
            continue
        model_id, name = variants[0]
        catalog[code] = {"model": name}
        if (len(variants) == 1 and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,159}", model_id)
                and not re.match(r"model_|placeholder|[0-9]+$", model_id, re.I)):
            catalog[code]["modelId"] = model_id
    return catalog


def subscribe(conn, sid, token):
    payload = json.dumps({"conversationId": sid}).encode()
    conn.request("POST", METHOD, body=HEADER.pack(0, len(payload)) + payload, headers={
        "Content-Type": CONTENT, "Connect-Protocol-Version": "1",
        "X-Codeium-Csrf-Token": token,
    })
    return conn.getresponse()


def updates(response):
    if response.status != 200 or response.getheader("Content-Type", "").split(";")[0] != CONTENT:
        raise ValueError("Invalid subscription")
    while True:
        flags, size = HEADER.unpack(response.read(HEADER.size))
        if flags or not 0 < size < 8_000_000:
            raise ValueError("Unsupported frame or end of stream")
        data = response.read(size)
        if len(data) != size:
            raise EOFError()
        update = json.loads(data)["update"]
        if not isinstance(update, dict):
            raise ValueError("Invalid update")
        yield update


class _Entry:
    def __init__(self):
        self.expires = monotonic() + LEASE
        self.latest = None
        self.generator = None
        self.sock = None
        self.deadline = 0

    def invalidate(self):
        self.latest = None
        if self.sock is not None:
            try:
                self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.sock = None


class Streams:
    def __init__(self):
        self._changed = threading.Condition()
        self._entries = {}
        self._workers = 0
        self._watching = False
        self._closed = False
        self._labels = {}
        self._refresh_at = 0
        self._loading = False

    def _refresh_labels(self):
        try:
            labels = model_labels()
        except Exception:
            # Missing optional metadata must not interrupt text or tool events.
            labels = {}
        with self._changed:
            self._labels = labels
            self._refresh_at = monotonic() + (300 if labels else 30)
            self._loading = False
            self._changed.notify_all()

    def get(self, sid, wait=0):
        return self._read(sid, None, wait, True)

    def wait_change(self, sid, previous, timeout):
        return self._read(sid, previous, timeout, False)

    def _read(self, sid, previous, timeout, create):
        end = monotonic() + timeout
        with self._changed:
            if sid in self._entries and self._entries[sid].expires <= monotonic():
                self.drop(sid)
            while sid not in self._entries:
                if not create or self._closed:
                    return None
                if len(self._entries) >= MAX_STREAMS:
                    oldest = min(self._entries, key=lambda key: self._entries[key].expires)
                    if self._entries[oldest].expires > monotonic() + LEASE - EVICT_AFTER:
                        return None
                    self.drop(oldest)
                if self._workers >= MAX_STREAMS:
                    remaining = end - monotonic()
                    if remaining <= 0:
                        return None
                    self._changed.wait(remaining)
                    continue
                self._entries[sid] = _Entry()
                if not self._watching:
                    self._watching = True
                    threading.Thread(target=self._watch, daemon=True).start()
                self._workers += 1
                threading.Thread(target=self._run, args=(sid, self._entries[sid]), daemon=True).start()
            entry = self._entries[sid]
            entry.expires = monotonic() + LEASE
            while self._entries.get(sid) is entry:
                if entry.sock is not None and monotonic() >= entry.deadline:
                    entry.invalidate()
                    self._changed.notify_all()
                latest = entry.latest
                if latest and entry.generator:
                    if monotonic() >= self._refresh_at and not self._loading:
                        self._loading = True
                        threading.Thread(target=self._refresh_labels, daemon=True).start()
                    model = self._labels.get(entry.generator)
                    if model:
                        latest = dict(latest, info={**latest["info"], **model})
                    elif self._loading:
                        latest = dict(latest, info=dict(latest["info"], modelPending=True))
                remaining = end - monotonic()
                if latest != previous or remaining <= 0:
                    break
                self._changed.wait(remaining)
            else:
                return None
        return deepcopy(latest)

    def drop(self, sid):
        with self._changed:
            entry = self._entries.pop(sid, None)
            if entry:
                entry.invalidate()
                self._changed.notify_all()

    def close(self):
        with self._changed:
            self._closed = True
            for sid in list(self._entries):
                self.drop(sid)

    def _watch(self):
        # Enforce a whole-frame deadline even if bytes keep trickling in.
        with self._changed:
            while self._workers:
                now = monotonic()
                wake = now + LEASE
                for sid, entry in list(self._entries.items()):
                    if now >= entry.expires:
                        self.drop(sid)
                        continue
                    wake = min(wake, entry.expires)
                    if entry.sock is not None:
                        if now >= entry.deadline:
                            entry.invalidate()
                            self._changed.notify_all()
                        else:
                            wake = min(wake, entry.deadline)
                self._changed.wait(max(0, wake - monotonic()))
            self._watching = False

    def _run(self, sid, entry):
        delay = RETRY
        try:
            while True:
                try:
                    self._listen(sid, entry)
                except Exception:
                    # Discard the entire projection. Never log frame or error details.
                    pass
                with self._changed:
                    if self._entries.get(sid) is not entry:
                        return
                    if entry.latest is not None:
                        delay = RETRY
                    entry.invalidate()
                    self._changed.notify_all()
                    if self._changed.wait_for(lambda: self._entries.get(sid) is not entry, delay):
                        return
                    delay = min(delay * 2, 8)
        finally:
            with self._changed:
                self._workers -= 1
                self._changed.notify_all()

    def _listen(self, sid, entry):
        host, port, token = endpoint()
        projection = Projection(sid)
        with closing(http.client.HTTPConnection(host, port, timeout=3)) as conn:
            conn.connect()
            conn.sock.settimeout(TIMEOUT)
            with self._changed:
                if self._entries.get(sid) is not entry:
                    return
                entry.sock = conn.sock
                entry.deadline = monotonic() + TIMEOUT
                self._changed.notify_all()
            with closing(subscribe(conn, sid, token)) as response:
                for update in updates(response):
                    projection.apply(update)
                    latest = projection.snapshot()
                    with self._changed:
                        if entry.sock is None or monotonic() >= entry.deadline:
                            return
                        entry.latest = latest
                        entry.generator = projection.generator()
                        entry.deadline = monotonic() + TIMEOUT
                        self._changed.notify_all()
