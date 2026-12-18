"""Jarvis's long-term memory for the HUD, kept as plain files you can read.

``~/.openjarvis/memory/facts.md``          things Jarvis was told to remember
``~/.openjarvis/memory/conversation.jsonl`` every exchange, one JSON per line

Both are loaded when the HUD starts, so Jarvis knows what was said before the
last restart. Nothing here leaves the PC except as part of the prompt sent to
whichever brain answers.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Dict, List

_lock = threading.Lock()
_MAX_FACTS = 80


def memory_dir() -> Path:
    from openjarvis.core.config import DEFAULT_CONFIG_DIR

    path = Path(DEFAULT_CONFIG_DIR) / "memory"
    path.mkdir(parents=True, exist_ok=True)
    return path


def facts() -> List[str]:
    path = memory_dir() / "facts.md"
    if not path.exists():
        return []
    lines = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("- "):
            lines.append(line[2:].strip())
    return lines[-_MAX_FACTS:]


def remember(fact: str) -> str:
    fact = " ".join(fact.split())[:300]
    if not fact:
        raise ValueError("Nothing to remember")
    with _lock:
        known = facts()
        if fact.lower() in (f.lower() for f in known):
            return "I already had that noted"
        path = memory_dir() / "facts.md"
        if not path.exists():
            path.write_text(
                "# What Jarvis remembers\n\n"
                "One fact per line. Edit or delete lines freely.\n\n",
                encoding="utf-8",
            )
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"- {fact}\n")
    return f"Noted: {fact}"


def forget(text: str) -> str:
    needle = text.strip().lower()
    if not needle:
        raise ValueError("Nothing to forget")
    with _lock:
        path = memory_dir() / "facts.md"
        if not path.exists():
            return "I had nothing like that noted"
        lines = path.read_text(encoding="utf-8").splitlines()
        kept = [
            line
            for line in lines
            if not (line.strip().startswith("- ") and needle in line.lower())
        ]
        if len(kept) == len(lines):
            return "I had nothing like that noted"
        path.write_text("\n".join(kept) + "\n", encoding="utf-8")
    return "Forgotten"


def log_turn(user: str, assistant: str) -> None:
    entry = {
        "time": time.strftime("%Y-%m-%d %H:%M"),
        "user": user[:2000],
        "assistant": assistant[:4000],
    }
    with _lock:
        path = memory_dir() / "conversation.jsonl"
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def recent(limit: int = 8) -> List[Dict[str, str]]:
    path = memory_dir() / "conversation.jsonl"
    if not path.exists():
        return []
    turns: List[Dict[str, str]] = []
    # The log only grows; reading the tail is enough.
    with path.open("rb") as handle:
        handle.seek(0, 2)
        handle.seek(max(0, handle.tell() - 64_000))
        tail = handle.read().decode("utf-8", "replace").splitlines()
    for line in tail[-limit * 2 :]:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict) and entry.get("user"):
            turns.append(
                {
                    "time": str(entry.get("time", "")),
                    "user": str(entry.get("user", "")),
                    "assistant": str(entry.get("assistant", "")),
                }
            )
    return turns[-limit:]


__all__ = ["facts", "forget", "log_turn", "memory_dir", "recent", "remember"]
