"""Register the macOS Antigravity desktop bridge for the current user."""
from pathlib import Path
import json
import os
import shutil
import sys
import tempfile

NAME = "tailagent-desktop"
SRC = Path(__file__).resolve().parents[1] / "src"
CONFIG = Path.home() / ".gemini/config"
DEFINITION = {
    "display_name": "TailAgent 桌面会话",
    "description": "允许本机 TailAgent 查看会话并向已有会话发送文字。停用后桌面续聊不可用。",
    "command": "/usr/bin/python3",
    "args": ["-I", "-B", "agy_client.py", "--sidecar"],
    "restart_policy": "on-failure",
}


def install():
    os.umask(0o077)
    if sys.platform != "darwin" or not (CONFIG.parent / "antigravity/bin/agentapi").is_file():
        raise SystemExit("请先在 Mac 上启动 Antigravity。")
    path = CONFIG / "config.json"
    if path.is_symlink() or path.stat().st_uid != os.getuid():
        raise SystemExit("请检查配置文件归属。")
    original = path.read_bytes()
    config = json.loads(original)
    entries = config.setdefault("sidecars", {})
    target = CONFIG / "sidecars" / NAME
    target.parent.mkdir(mode=0o700, exist_ok=True)
    if target.parent.is_symlink() or NAME in entries or os.path.lexists(target):
        raise SystemExit("已有同名 Sidecar，已保留原配置。")
    entries[NAME] = {"enabled": True}
    with tempfile.TemporaryDirectory(dir=CONFIG) as temporary:
        stage = Path(temporary) / NAME
        stage.mkdir(mode=0o700)
        for file in ["agy_client.py", "agy_history.py", "agy_stream.py", "agy_projection.py"]:
            shutil.copyfile(SRC / file, stage / file)
        (stage / "sidecar.json").write_text(json.dumps(DEFINITION, ensure_ascii=False, indent=2))
        updated = Path(temporary) / "config.json"
        updated.write_text(json.dumps(config, ensure_ascii=False, indent=2))
        if path.read_bytes() != original or target.exists():
            raise SystemExit("配置已变化，请重新核对。")
        stage.rename(target)
        try:
            if path.read_bytes() != original:
                raise SystemExit("配置已变化，请重新核对。")
            updated.replace(path)
        except BaseException:
            if updated.exists():
                target.rename(stage)
            raise
    print("已注册 TailAgent 桌面会话。可在 Antigravity 的 Automations 中停用。")


if __name__ == "__main__":
    install()
