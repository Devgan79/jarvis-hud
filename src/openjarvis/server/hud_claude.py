"""A warm `claude` CLI process per HUD conversation.

Starting the CLI costs a couple of seconds, which is most of the delay a voice
assistant can avoid. So instead of one process per question, the HUD keeps one
running per conversation and feeds it messages over stdin (stream-json). The
process holds the conversation itself, so only the newest message is sent.

Sessions are keyed by (model, system prompt, conversation id). Idle ones are
closed after a while, and only a few are kept at once: each is a Node process.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

logger = logging.getLogger(__name__)

_IDLE_SECONDS = 15 * 60
_MAX_SESSIONS = 2
_TURN_TIMEOUT_SECONDS = 120
_TOOLS = "WebSearch,WebFetch"


def claude_exe() -> Optional[str]:
    return shutil.which("claude")


def brain_workdir() -> Path:
    """A neutral folder, so the CLI picks up no project instructions."""
    base = os.environ.get("LOCALAPPDATA") or str(Path.home())
    path = Path(base) / "JarvisHUD" / "brain"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _active_monitor_box() -> Optional[tuple]:
    """Bounds of the monitor holding the window in use, or None for everything."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            pass
        window = user32.GetForegroundWindow()
        if not window:
            return None

        class MonitorInfo(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT),
                ("dwFlags", wintypes.DWORD),
            ]

        info = MonitorInfo()
        info.cbSize = ctypes.sizeof(MonitorInfo)
        monitor = user32.MonitorFromWindow(window, 2)
        if not user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
            return None
        box = info.rcMonitor
        return (box.left, box.top, box.right, box.bottom)
    except Exception:
        logger.debug("Could not find the active monitor", exc_info=True)
        return None


def capture_screen_jpeg(max_width: int = 1568) -> Optional[bytes]:
    """Grab the screen in use as a JPEG, or None when that is not possible.

    With several monitors this is the one holding the window you are working
    in, not always the main display.
    """
    try:
        from PIL import ImageGrab

        box = _active_monitor_box()
        image = ImageGrab.grab(bbox=box, all_screens=True) if box else ImageGrab.grab()
        if image.width > max_width:
            height = round(image.height * max_width / image.width)
            image = image.resize((max_width, height))
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="JPEG", quality=80)
        return buffer.getvalue()
    except Exception:
        logger.warning("Screen capture failed", exc_info=True)
        return None


class ClaudeSession:
    """One long-lived `claude -p` process speaking stream-json both ways."""

    def __init__(self, model: str, system: str) -> None:
        exe = claude_exe()
        if exe is None:
            raise RuntimeError("The claude command line tool is not installed")
        args = [
            exe,
            "-p",
            "--model",
            model,
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--no-session-persistence",
            "--disable-slash-commands",
            "--strict-mcp-config",
            "--system-prompt",
            system,
            # Read-only web access. No shell, no file access.
            "--tools",
            _TOOLS,
            "--allowedTools",
            _TOOLS,
        ]
        # A server started from inside a Claude Code session would look nested.
        env = {
            key: value
            for key, value in os.environ.items()
            if not key.startswith("CLAUDE_CODE") and key != "CLAUDECODE"
        }
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        self._process = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=str(brain_workdir()),
            env=env,
            creationflags=flags,
        )
        self._events: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue()
        self.lock = threading.Lock()
        self.turns = 0
        self.last_used = time.time()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        assert self._process.stdout
        for raw in self._process.stdout:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                self._events.put(json.loads(line))
            except ValueError:
                continue
        self._events.put(None)  # process ended

    @property
    def alive(self) -> bool:
        return self._process.poll() is None

    def ask(self, content: List[Dict[str, Any]]) -> Iterator[Dict[str, Any]]:
        """Send one user message; yield events up to and including `result`."""
        assert self._process.stdin
        message = {"type": "user", "message": {"role": "user", "content": content}}
        try:
            self._process.stdin.write((json.dumps(message) + "\n").encode("utf-8"))
            self._process.stdin.flush()
        except (ValueError, OSError) as exc:
            # Closed underneath us, e.g. an interrupted reply dropped this
            # session while the next question was already waiting for it.
            raise RuntimeError("The Claude process is no longer running") from exc
        self.turns += 1
        self.last_used = time.time()
        while True:
            try:
                event = self._events.get(timeout=_TURN_TIMEOUT_SECONDS)
            except queue.Empty as exc:
                raise TimeoutError("Claude took too long to answer") from exc
            if event is None:
                raise RuntimeError("The Claude process exited")
            yield event
            if event.get("type") == "result":
                self.last_used = time.time()
                return

    def close(self) -> None:
        try:
            if self._process.stdin:
                self._process.stdin.close()
        except OSError:
            pass
        if self._process.poll() is None:
            self._process.kill()
        try:
            self._process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


class ClaudeSessions:
    """Small pool of warm sessions."""

    def __init__(self) -> None:
        self._sessions: Dict[str, ClaudeSession] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _key(model: str, system: str, conversation: str) -> str:
        digest = hashlib.sha256(system.encode("utf-8")).hexdigest()[:16]
        return f"{model}:{digest}:{conversation}"

    def get(self, model: str, system: str, conversation: str) -> ClaudeSession:
        key = self._key(model, system, conversation)
        with self._lock:
            now = time.time()
            for other_key, session in list(self._sessions.items()):
                if not session.alive or now - session.last_used > _IDLE_SECONDS:
                    session.close()
                    del self._sessions[other_key]
            session = self._sessions.get(key)
            if session is None:
                while len(self._sessions) >= _MAX_SESSIONS:
                    oldest = min(
                        self._sessions, key=lambda k: self._sessions[k].last_used
                    )
                    self._sessions.pop(oldest).close()
                session = ClaudeSession(model, system)
                self._sessions[key] = session
            return session

    def drop(self, model: str, system: str, conversation: str) -> None:
        key = self._key(model, system, conversation)
        with self._lock:
            session = self._sessions.pop(key, None)
        if session is not None:
            session.close()

    def close_all(self) -> None:
        with self._lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        for session in sessions:
            session.close()


sessions = ClaudeSessions()


def user_content(
    text: str, screen_jpeg: Optional[bytes] = None
) -> List[Dict[str, Any]]:
    """Build the content blocks for one spoken message."""
    stamp = datetime.now().strftime("%A %d %B %Y, %I:%M %p")
    blocks: List[Dict[str, Any]] = []
    if screen_jpeg:
        blocks.append(
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": base64.b64encode(screen_jpeg).decode("ascii"),
                },
            }
        )
        text = f"(This is a screenshot of my screen right now.)\n{text}"
    blocks.append({"type": "text", "text": f"[Local time: {stamp}]\n{text}"})
    return blocks


__all__ = [
    "ClaudeSession",
    "brain_workdir",
    "capture_screen_jpeg",
    "claude_exe",
    "sessions",
    "user_content",
]
