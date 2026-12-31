"""Project one desktop subscription onto public chat fields only."""
import re


def model_code(value):
    return value if isinstance(value, str) and re.fullmatch(r"MODEL_PLACEHOLDER_M[0-9]{1,10}", value) else None


def _generator(metadata):
    if not isinstance(metadata, dict):
        return None
    usage = metadata.get("modelUsage")
    recorded = usage.get("model") if isinstance(usage, dict) else None
    generated = metadata.get("generatorModel")
    if generated and recorded and generated != recorded:
        return None
    return model_code(generated or recorded)


_TOOL_NAMES = {
    "RUN_COMMAND": "执行命令",
    "VIEW_FILE": "读取文件",
    "LIST_DIRECTORY": "查看目录",
    "GREP_SEARCH": "搜索文件",
    "FIND_BY_NAME": "搜索文件",
    "CODE_ACTION": "编辑文件",
    "WRITE_TO_FILE": "写入文件",
    "SEARCH_WEB": "搜索网页",
    "MCP_TOOL": "调用工具",
}


def _object(value):
    if not isinstance(value, dict):
        raise ValueError("Expected an update object")
    return value


def _string(value):
    if not isinstance(value, str):
        raise ValueError("Expected a string field")
    return value


def _tokens(value):
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 16:
        value = int(value)
    return value if type(value) is int and 0 <= value < 2**53 else None


def _context(usage):
    if isinstance(usage, dict):
        used = _tokens(usage.get("estimatedTokensUsed"))
        size = _tokens(usage.get("maxContextTokens"))
        if size and used is not None and used <= size:
            return {"contextUsed": used, "contextSize": size}
    return {}


def _step(row):
    kind = _string(_object(row).get("type")).removeprefix("CORTEX_STEP_TYPE_")
    status = _string(row.get("status", "")).removeprefix("CORTEX_STEP_STATUS_")
    if kind == "USER_INPUT":
        data = _object(row.get("userInput"))
        return "user", _string(data.get("userResponse", "")), "", None
    if kind == "PLANNER_RESPONSE":
        data = _object(row.get("plannerResponse", {}))
        response = _string(data.get("response", ""))
        modified = _string(data.get("modifiedResponse", ""))
        text = (response or modified) if status == "DONE" else (modified or response)
        return "answer", text, "generating" if status == "GENERATING" else "", _generator(row.get("metadata"))
    # A running generic step can be replaced in place by the concrete tool.
    # Its payload and the tool name are not public until then.
    if kind == "GENERIC" and status == "RUNNING" and isinstance(row.get("generic"), dict):
        return "tool", "调用工具", "running", None
    if kind in _TOOL_NAMES:
        if status in ("FAILED", "ERROR", "CANCELLED", "CANCELED"):
            state = "failed"
        elif status == "DONE":
            state = "done"
        elif status in ("RUNNING", "GENERATING", "EXECUTING"):
            state = "running"
        else:
            return None
        return "tool", _TOOL_NAMES[kind], state, None
    return None


def _merge(previous, batch, first):
    length = _object(batch).get("totalLength", None if first else len(previous))
    indices = batch.get("indices", [])
    rows = batch.get("steps", [])
    if (type(length) is not int or length < 0 or not isinstance(indices, list)
            or not isinstance(rows, list) or len(rows) != len(indices)
            or any(type(i) is not int or not 0 <= i < length for i in indices)
            or len(set(indices)) != len(indices)):
        raise ValueError("Invalid step update")
    # Validate tail coverage before allocating space based on an untrusted length.
    added = max(0, length - len(previous))
    if sum(i >= len(previous) for i in indices) != added:
        raise ValueError("Incomplete step update")
    result = previous[:length] + [None] * added
    for index, row in zip(indices, rows):
        result[index] = _step(row)
    return result


class Projection:
    """A reconnect starts a new projection, never a delta on old state."""

    def __init__(self, sid):
        if not _string(sid):
            raise ValueError("Missing conversation ID")
        self._sid = sid
        self._trajectory = None
        self._rows = []
        self._running = False
        self._status_busy = False
        self._fully_idle = True
        self._info = {}

    def apply(self, update):
        first = self._trajectory is None
        if _object(update).get("conversationId", None if first else self._sid) != self._sid:
            raise ValueError("Wrong conversation")
        trajectory = _string(update.get("trajectoryId", self._trajectory))
        if not trajectory or (not first and trajectory != self._trajectory):
            raise ValueError("Wrong trajectory")
        main = _object(update.get("mainTrajectoryUpdate", {}))
        rows = self._rows
        if first or "stepsUpdate" in main:
            rows = _merge(rows, main.get("stepsUpdate"), first)
        running = self._running or len(rows) > len(self._rows)
        if "status" in update or "fullyIdle" in update:
            # Independent deltas must not clear a conflicting busy signal.
            idle = update.get("fullyIdle", self._fully_idle)
            if type(idle) is not bool:
                raise ValueError("Invalid idle state")
            if "status" in update:
                self._status_busy = _string(update["status"]) != "CASCADE_RUN_STATUS_IDLE"
            self._fully_idle = idle
            running = not idle or self._status_busy
        if "contextWindowUsage" in update:
            self._info = _context(update["contextWindowUsage"])
        self._trajectory = trajectory
        self._rows = rows
        self._running = running

    def generator(self):
        # A user step starts a new turn even if it has no answer yet.
        for item in reversed(self._rows):
            if item and item[0] in ("user", "answer"):
                return item[3]

    def snapshot(self):
        steps = {}
        activity = []
        phase = "正在处理"
        for index, item in enumerate(self._rows):
            if item is None:
                continue
            role, text, state, _ = item
            if role == "user":
                activity = []
                phase = "正在处理"
            if role == "tool":
                activity.append({"name": text, "state": state})
                phase = "正在使用工具" if state == "running" else "正在处理"
            elif role == "answer":
                phase = "正在回答" if state == "generating" else "正在处理"
            if role != "tool" and text:
                steps[index] = {"role": role, "text": text}
        return {
            "steps": steps, "count": len(self._rows), "running": self._running,
            "phase": phase if self._running else "", "info": self._info.copy(),
            "activity": activity, "tools": len(activity),
        }
