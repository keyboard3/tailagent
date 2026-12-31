"""Project approved App conversations and submit revision-checked user turns."""
from contextlib import closing, contextmanager
from datetime import datetime
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess

SID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
PENDING = re.compile(rb"([0-9]{1,19})\n([0-9a-f]{64})\n(accepted\n)?")
IDLE = "CASCADE_RUN_STATUS_IDLE"
SESSIONS = """
SELECT s.conversation_id AS sid, s.title, s.status, s.not_fully_idle,
       s.step_count, s.last_modified_time, h.project, h.step_count AS indexed,
       h.last_modified_time AS stamp
FROM conversation_summaries s JOIN conversations_fts h USING (conversation_id)
WHERE s.app_data_dir='antigravity' AND s.nesting_depth=0
  AND s.parent_conversation_id='' AND s.killed=0 AND s.battle_id=''
  AND h.chunk_index=-1 AND h.archived=0
  AND NOT EXISTS (SELECT 1 FROM conversation_parents p
                  WHERE p.conversation_id=s.conversation_id AND p.parent_id!='')
"""


def fingerprint(path):
    stat = path.stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


@contextmanager
def snapshot(path):
    # macOS SQLite may reject a read-only WAL database after a clean shutdown.
    # Never use immutable while there might be uncheckpointed transactions.
    logs = [Path(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")]
    before = fingerprint(path)
    clean = not any(log.exists() for log in logs)
    uri = path.as_uri() + "?mode=ro" + ("&immutable=1" if clean else "")
    with closing(sqlite3.connect(uri, uri=True, timeout=1)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        version, = db.execute("SELECT version FROM search_schema_version")
        if version[0] != 3:
            raise ValueError("Unsupported search index")
        yield db
    if clean and (any(log.exists() for log in logs) or before != fingerprint(path)):
        raise ValueError("Index changed during read")


def timestamp(row):
    dt = datetime.fromisoformat(row["last_modified_time"])
    if dt.tzinfo is None:
        raise ValueError("Missing timezone")
    return int(dt.timestamp()) * 10**9 + dt.microsecond * 1000


def busy(row):
    return (row["status"] != IDLE or bool(row["not_fully_idle"])
            or row["indexed"] != row["step_count"] or row["stamp"] != timestamp(row))


def segments(chunk, key):
    body = chunk[key + "_body"].encode()
    raw = chunk[key + "_step_byte_offsets"]
    offsets = json.loads(raw) if raw else []
    if not isinstance(offsets, list) or bool(body) != bool(offsets):
        raise ValueError("Missing offsets")
    previous = chunk["chunk_first_step"] - 1
    start = 0
    for i, (step, offset) in enumerate(offsets):
        end = offsets[i + 1][1] if i + 1 < len(offsets) else len(body)
        if (type(step) is not int or type(offset) is not int or type(end) is not int
                or not previous < step <= chunk["chunk_last_step"]
                or offset != start or not start < end <= len(body) or body[end - 1] != 10):
            raise ValueError("Invalid step boundary")
        text = body[start:end - 1].decode()
        yield step, "user" if key == "user" else "answer", text
        previous, start = step, end


def transcript(chunks, count):
    messages = {}
    first = 0
    for index, chunk in enumerate(chunks):
        last = chunk["chunk_last_step"]
        if (chunk["chunk_index"] != index or chunk["chunk_first_step"] != first
                or not first <= last < count or chunk["archived"] != 0):
            raise ValueError("Incomplete chunks")
        for key in ("user", "agent"):
            for step, role, text in segments(chunk, key):
                if step in messages:
                    raise ValueError("Duplicate step")
                messages[step] = dict(role=role, text=text)
        first = last + 1
    if first != count:
        raise ValueError("Truncated index")
    return {i: messages[i] for i in sorted(messages) if messages[i]["text"].strip()}


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def submit(root, sid, text, model=None):
    command = [str(root / "bin/agentapi"), "send-message", "--as-user"]
    if model is not None:
        command.append("--model=" + model)
    command.extend([sid, text])
    result = subprocess.run(command, timeout=18, check=True, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    ack = json.loads(result.stdout)["response"]["sendMessage"]
    return ack["recipientId"] == sid and ack["content"] == text


class History:
    def __init__(self, root, streams=None):
        self.root = root
        self.streams = streams
        self.path = root / "conversation_summaries.db"
        self.state = Path.cwd()
        # Keep only acknowledged messages that the App has not indexed yet.
        self.echo = {}
        # Match an acknowledged model request to its own user step only.
        self.requested_models = {}

    def marker(self, sid):
        return self.state / (sid + ".pending")

    def catalog(self):
        with snapshot(self.path) as db:
            rows = db.execute(SESSIONS + " ORDER BY s.last_modified_time DESC").fetchall()
        result = []
        for row in rows:
            sid = row["sid"]
            if not SID.fullmatch(sid):
                continue
            running = self.view(sid)[0]["running"] if self.marker(sid).exists() else busy(row)
            result.append(dict(sessionId=sid, title=row["title"], project=row["project"],
                               ts=timestamp(row) // 10**9, running=running))
        return {"rows": result}

    def _member(self, sid):
        # Catalog eligibility (including archive status) applies to both transports.
        with snapshot(self.path) as db:
            row = db.execute(SESSIONS + " AND s.conversation_id=?", (sid,)).fetchone()
        if row is None:
            if self.streams:
                self.streams.drop(sid)
            raise ValueError("Conversation unavailable")
        return row

    def _indexed(self, sid):
        with snapshot(self.path) as db:
            row, = db.execute(SESSIONS + " AND s.conversation_id=?", (sid,))
            chunks = db.execute("""
                SELECT * FROM conversations_fts WHERE conversation_id=? AND chunk_index!=-1
                ORDER BY chunk_index
            """, (sid,))
            try:
                steps = transcript(chunks, row["indexed"])
            except (ValueError, TypeError, IndexError, KeyError):
                steps = {}

        return row, steps

    def view(self, sid, live=None):
        if live is not None:
            row = self._member(sid)
            if live["count"] < row["step_count"]:
                # A lagging stream must not replace a newer committed transcript.
                live = None
        if live is None:
            row, steps = self._indexed(sid)
            stale = not steps or row["indexed"] != row["step_count"] or row["stamp"] != timestamp(row)
            view = dict(sessionId=sid, messages=list(steps.values()), running=busy(row) or stale, live=False)
            if stale:
                view["notice"] = "桌面搜索索引尚未同步或不完整，暂不能发送。"
            elif self.streams:
                view["notice"] = "正在重连，暂时显示桌面索引。可继续编辑草稿，重连后再发送。"
        else:
            steps = live["steps"]
            # A newer live turn is visible immediately. Keep admission blocked
            # until the durable catalog catches up with its step count.
            view = dict(sessionId=sid, live=True,
                        messages=[steps[i] for i in sorted(steps)],
                        running=live["running"] or busy(row) or live["count"] != row["step_count"],
                        info=live["info"], tools=live["tools"], activity=live["activity"])
        marker = self.marker(sid)
        if marker.exists():
            try:
                with marker.open("rb") as stream:
                    pending = PENDING.fullmatch(stream.read(128))
            except OSError:
                pending = None
            # A status change alone cannot establish that this particular turn arrived.
            indexed = pending and any(
                i >= int(pending[1]) and msg["role"] == "user" and digest(msg["text"].strip()) == pending[2].decode()
                for i, msg in steps.items()
            )
            # A live echo may disappear on disconnect. Retain the acknowledged
            # text until the same user step is committed to the fallback index.
            durable = indexed and live is None
            if indexed and live is not None and not view["running"]:
                _, saved = self._indexed(sid)
                durable = any(
                    i >= int(pending[1]) and msg["role"] == "user" and digest(msg["text"].strip()) == pending[2].decode()
                    for i, msg in saved.items()
                )
            if durable:
                self.echo.pop(sid, None)
            if not view["running"] and durable:
                marker.unlink()
            else:
                view["running"] = True
                if live and not indexed:
                    # The new user step has not replaced the previous turn yet.
                    view["info"] = {k: v for k, v in live["info"].items()
                                    if k not in ("model", "modelId", "modelPending")}
                    view.update(tools=0, activity=[])
                if pending and pending[3]:
                    text = self.echo.get(sid)
                    if text and not indexed and digest(text.strip()) == pending[2].decode():
                        view["messages"].append(dict(role="user", text=text))
                    if not live:
                        view["notice"] = "已发送，实时连接暂不可用，等待桌面索引更新。"
                    elif not indexed:
                        view["notice"] = "桌面端已接收，正在等待会话更新。"
                else:
                    view.update(unconfirmed=True, notice="发送结果尚未确认，请在桌面核对，勿重复发送。")
        if live and sid in self.requested_models:
            position, fingerprint, requested = self.requested_models[sid]
            actual = view["info"].get("modelId")
            if actual and actual != requested:
                latest_user = max((i for i, msg in steps.items() if msg["role"] == "user"), default=-1)
                if latest_user == position and digest(steps[position]["text"].strip()) == fingerprint:
                    view["info"] = dict(view["info"], requestedModelId=requested)
        if view["running"]:
            view["phase"] = (live and live["phase"]) or "正在处理"
        payload = json.dumps([tuple(row), view], ensure_ascii=False)
        view["revision"] = int(digest(payload)[:13], 16)
        return view, row["step_count"]

    def request(self, method, params):
        if method == "catalog":
            return self.catalog()
        sid = params["sid"]
        if not SID.fullmatch(sid) or method not in ("open", "read", "send"):
            raise ValueError("Invalid request")
        live = None
        if self.streams:
            self._member(sid)
            live = self.streams.get(sid, wait=1.0 if method == "open" else 0)
        view, count = self.view(sid, live)
        revision = params.get("revision")
        if method != "send":
            if (method == "read" and revision == view["revision"]
                    and view["running"] and view["live"]):
                latest = self.streams.wait_change(sid, live, 0.16)
                if latest != live:
                    view, _ = self.view(sid, latest)
            if method == "read" and revision == view["revision"]:
                return {"unchanged": True}
            return view
        if type(revision) is not int or revision != view["revision"]:
            return {"conflict": True}
        if self.streams and not view["live"]:
            return {"refusal": "stream_unavailable"}
        if view["running"]:
            return {"refusal": "session_busy"}
        text = params.get("text")
        model = params.get("modelId")
        if model is not None and (not isinstance(model, str) or not re.fullmatch(
                r"[A-Za-z0-9][A-Za-z0-9_.-]{0,159}", model)):
            return {"refusal": "not_sent"}
        if (not isinstance(text, str) or not text.strip() or "\0" in text
                or text.startswith("-") or len(text.encode()) > 128 * 1024):
            return {"refusal": "not_sent"}

        # The relay serializes requests. Reserve before launch, even across restarts.
        with self.marker(sid).open("x") as marker:
            marker.write(f"{count}\n{digest(text.strip())}\n")
            marker.flush()
            os.fsync(marker.fileno())
            try:
                accepted = submit(self.root, sid, text, model)
            except OSError as error:
                # Only release the reservation for a definite failure to exec.
                if (isinstance(error, (FileNotFoundError, PermissionError, NotADirectoryError))
                        or error.errno in (errno.E2BIG, errno.ENOEXEC)):
                    self.marker(sid).unlink()
                    return {"refusal": "not_sent"}
                accepted = False
            except (subprocess.SubprocessError, ValueError, KeyError, TypeError):
                accepted = False
            if accepted:
                marker.write("accepted\n")
                self.requested_models.pop(sid, None)
                if model:
                    if len(self.requested_models) >= 64:
                        self.requested_models.pop(next(iter(self.requested_models)))
                    self.requested_models[sid] = (count, digest(text.strip()), model)
                if len(self.echo) >= 32:
                    self.echo.pop(next(iter(self.echo)))
                self.echo[sid] = text
        return self.view(sid, self.streams.get(sid) if self.streams else None)[0]
