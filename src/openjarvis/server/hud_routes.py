"""Server side of the JARVIS HUD: voices, the Claude brain, and desktop actions.

Three small things the HUD needs that the generic API does not offer:

* ``GET  /v1/hud/voices`` -- the voices the HUD can speak with.
* ``GET  /v1/hud/brains`` + ``POST /v1/hud/chat`` -- use the locally installed
  ``claude`` CLI as the language model, under the user's own Claude login.
* ``POST /v1/hud/action`` -- a short, fixed list of things Jarvis may do on
  this PC (open a web page, press a media key, search Spotify, launch an app).

Nothing here runs arbitrary commands: actions are matched against an allowlist
and never reach a shell.
"""

from __future__ import annotations

import asyncio
import atexit
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
import webbrowser
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from openjarvis.server import hud_audio, hud_memory, hud_openrouter
from openjarvis.server.hud_claude import (
    capture_screen_jpeg,
    claude_exe,
    sessions,
    user_content,
)

logger = logging.getLogger(__name__)

hud_router = APIRouter(prefix="/v1/hud", tags=["hud"])
atexit.register(sessions.close_all)

# ---------------------------------------------------------------------------
# Voices
# ---------------------------------------------------------------------------

_voices_cache: Optional[List[Dict[str, str]]] = None

# Shown first: the most natural, conversational voices in the catalogue.
_FEATURED = (
    "en-US-AndrewMultilingualNeural",
    "en-US-BrianMultilingualNeural",
    "en-GB-RyanNeural",
    "en-US-AvaMultilingualNeural",
    "en-US-EmmaMultilingualNeural",
    "en-GB-SoniaNeural",
)


def _pretty_voice_name(short_name: str) -> str:
    # "en-US-AndrewMultilingualNeural" -> "Andrew"
    name = short_name.split("-", 2)[-1]
    for suffix in ("MultilingualNeural", "Neural", "Multilingual"):
        name = name.replace(suffix, "")
    return name or short_name


@hud_router.get("/voices")
async def list_voices() -> Dict[str, Any]:
    """English (and Hindi) Edge voices, natural-sounding ones first."""
    global _voices_cache
    if _voices_cache is None:
        try:
            import edge_tts

            raw = await edge_tts.list_voices()
        except Exception as exc:
            logger.warning("Could not list Edge voices: %s", exc)
            return {"voices": [], "available": False}

        voices = []
        for voice in raw:
            locale = voice.get("Locale", "")
            if not (locale.startswith("en-") or locale == "hi-IN"):
                continue
            short = voice.get("ShortName", "")
            voices.append(
                {
                    "id": short,
                    "name": _pretty_voice_name(short),
                    "gender": voice.get("Gender", ""),
                    "locale": locale,
                    "natural": "Multilingual" in short,
                }
            )
        order = {name: index for index, name in enumerate(_FEATURED)}
        voices.sort(
            key=lambda v: (order.get(v["id"], len(order)), v["locale"], v["name"])
        )
        _voices_cache = voices
    fish = hud_openrouter.voice_option()
    voices = ([fish] if fish else []) + _voices_cache
    return {"voices": voices, "available": True}


# ---------------------------------------------------------------------------
# Claude brain (the official `claude` CLI, kept warm per conversation)
# ---------------------------------------------------------------------------

_CLAUDE_MODELS = {
    "claude-fast": ("haiku", "Claude Haiku (fast)"),
    "claude-smart": ("sonnet", "Claude Sonnet (smarter)"),
}
_NOT_LOGGED_IN = (
    "Claude is installed but not signed in. Ask the person who set me up to run "
    "the Claude sign-in again."
)
_DONE = "data: [DONE]\n\n"


@hud_router.get("/brains")
async def list_brains() -> Dict[str, Any]:
    """Extra language models the HUD can use beyond the server's own list."""
    # OpenRouter only. Claude is offered just when no OpenRouter key is set,
    # so the HUD is never left without any brain at all.
    brains = list(await asyncio.to_thread(hud_openrouter.free_brains))
    if not brains and claude_exe():
        for brain_id, (_, label) in _CLAUDE_MODELS.items():
            brains.append({"id": brain_id, "label": label, "kind": "claude"})
    return {"brains": brains}


class HudChatMessage(BaseModel):
    role: str
    content: str


class HudChatRequest(BaseModel):
    brain: str = "claude-fast"
    system: str = ""
    messages: List[HudChatMessage] = Field(default_factory=list)
    # One id per HUD page load; the warm process holds that conversation.
    conversation: str = "default"
    # Attach a screenshot of the user's screen to this message.
    screen: bool = False


class HudWarmRequest(BaseModel):
    brain: str = "claude-fast"
    system: str = ""
    conversation: str = "default"


def _model_for(brain: str) -> str:
    return _CLAUDE_MODELS.get(brain, _CLAUDE_MODELS["claude-fast"])[0]


def _transcript(messages: List[HudChatMessage]) -> str:
    """Flatten earlier turns into one prompt for a process that has not seen them."""
    if not messages:
        return ""
    *history, last = messages
    lines = []
    if history:
        lines.append("Conversation so far:")
        for message in history[-12:]:
            speaker = "User" if message.role == "user" else "You"
            lines.append(f"{speaker}: {message.content}")
        lines.append("")
        lines.append("Reply to the user's next message.")
        lines.append("")
    lines.append(last.content)
    return "\n".join(lines)


def _chunk(text: str) -> str:
    payload = {"choices": [{"index": 0, "delta": {"content": text}}]}
    return f"data: {json.dumps(payload)}\n\n"


def _claude_stream(request: HudChatRequest) -> Iterator[str]:
    """Answer one message through the warm Claude process, as SSE chunks.

    A plain (blocking) generator on purpose: Starlette iterates it in a worker
    thread, which works on every asyncio event loop Windows may be using.
    """
    model = _model_for(request.brain)
    system = request.system or "You are JARVIS, a helpful voice assistant."
    key = (model, system, request.conversation)
    screen = capture_screen_jpeg() if request.screen else None

    for attempt in (1, 2, 3):
        try:
            session = sessions.get(*key)
        except (RuntimeError, OSError) as exc:
            yield _chunk(str(exc))
            break

        # A fresh process has not heard the earlier turns; a warm one has.
        fresh = session.turns == 0
        text = _transcript(request.messages) if fresh else request.messages[-1].content
        sent_text = False
        retry = False
        with session.lock:
            try:
                for event in session.ask(user_content(text, screen)):
                    kind = event.get("type")
                    if kind == "stream_event":
                        inner = event.get("event", {})
                        delta = inner.get("delta", {})
                        if (
                            inner.get("type") == "content_block_delta"
                            and delta.get("type") == "text_delta"
                            and delta.get("text")
                        ):
                            sent_text = True
                            yield _chunk(delta["text"])
                        elif inner.get("type") == "content_block_start":
                            block = inner.get("content_block", {})
                            if block.get("type") in ("tool_use", "server_tool_use"):
                                tool = json.dumps({"tool": block.get("name", "tool")})
                                yield f"event: tool_call_start\ndata: {tool}\n\n"
                            elif sent_text and block.get("type") == "text":
                                # New text after a tool call: keep sentences apart.
                                yield _chunk(" ")
                    elif kind == "result":
                        result = str(event.get("result") or "")
                        if event.get("is_error"):
                            sessions.drop(*key)
                            if "not logged in" in result.lower() or "/login" in result:
                                yield _chunk(_NOT_LOGGED_IN)
                            elif not sent_text:
                                yield _chunk(
                                    f"Claude returned an error: {result[:200]}"
                                )
                        elif not sent_text and result:
                            yield _chunk(result)
            except GeneratorExit:
                # The listener hung up mid-reply; the process is mid-turn, so
                # it cannot be reused.
                sessions.drop(*key)
                raise
            except (RuntimeError, TimeoutError, OSError) as exc:
                logger.warning("Claude session failed: %s", exc)
                sessions.drop(*key)
                if not sent_text and attempt < 3:
                    retry = True
                else:
                    yield _chunk(" Sorry, I lost my connection to Claude.")
        if not retry:
            break
    yield _DONE


def _openrouter_stream(request: HudChatRequest) -> Iterator[str]:
    system = request.system or "You are JARVIS, a helpful voice assistant."
    turns = [{"role": m.role, "content": m.content} for m in request.messages[-13:]]
    # These models cannot browse, so look things up for them first.
    from openjarvis.server.hud_search import live_context  # noqa: PLC0415

    if request.screen and turns:
        shot = capture_screen_jpeg()
        if shot:
            turns[-1]["content"] = (
                "(A screenshot of the screen I am working on is attached.)\n"
                + turns[-1]["content"]
            )
            tool = json.dumps({"tool": "screen"})
            yield f"event: tool_call_start\ndata: {tool}\n\n"
            yield from hud_openrouter.stream_vision(system, turns, shot)
            yield _DONE
            return

    context = live_context(turns[-1]["content"], system) if turns else ""
    if context:
        turns[-1]["content"] += context
        tool = json.dumps({"tool": "web search"})
        yield f"event: tool_call_start\ndata: {tool}\n\n"
    yield from hud_openrouter.stream_chat(request.brain, system, turns)
    yield _DONE


@hud_router.post("/chat")
async def hud_chat(request: HudChatRequest) -> StreamingResponse:
    """Stream a reply from Claude as OpenAI-style SSE chunks."""
    if not request.messages:
        raise HTTPException(status_code=400, detail="No messages")
    return StreamingResponse(
        _openrouter_stream(request)
        if request.brain.startswith(hud_openrouter.BRAIN_PREFIX)
        else _claude_stream(request),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@hud_router.post("/warm")
async def hud_warm(request: HudWarmRequest) -> Dict[str, Any]:
    """Start the Claude process ahead of the first question."""
    system = request.system or "You are JARVIS, a helpful voice assistant."
    try:
        await asyncio.to_thread(
            sessions.get, _model_for(request.brain), system, request.conversation
        )
    except (RuntimeError, OSError) as exc:
        return {"ok": False, "message": str(exc)}
    return {"ok": True}


# ---------------------------------------------------------------------------
# Desktop actions (allowlisted; never a shell)
# ---------------------------------------------------------------------------

# Windows virtual-key codes for the media keys every player listens to.
_MEDIA_KEYS = {
    "play_pause": 0xB3,
    "next": 0xB0,
    "previous": 0xB1,
    "stop": 0xB2,
    "volume_up": 0xAF,
    "volume_down": 0xAE,
    "mute": 0xAD,
}

# Apps Jarvis may launch, by spoken name. Values are fixed commands or URIs.
_APPS = {
    "notepad": "notepad.exe",
    "calculator": "calc.exe",
    "explorer": "explorer.exe",
    "files": "explorer.exe",
    "paint": "mspaint.exe",
    "settings": "ms-settings:",
    "spotify": "spotify:",
    "camera": "microsoft.windows.camera:",
    "clock": "ms-clock:",
    "calendar": "outlookcal:",
    "mail": "mailto:",
    "store": "ms-windows-store:",
    "task manager": "taskmgr.exe",
    "terminal": "wt.exe",
    "vs code": "code",
    "vscode": "code",
}


class HudAction(BaseModel):
    type: str
    value: str = ""


def _press_key(vk: int, times: int = 1) -> None:
    import ctypes

    user32 = ctypes.windll.user32  # type: ignore[attr-defined]
    for _ in range(times):
        user32.keybd_event(vk, 0, 0, 0)
        user32.keybd_event(vk, 0, 2, 0)


def _open_target(target: str) -> None:
    if sys.platform == "win32":
        os.startfile(target)  # noqa: S606 - target comes from the allowlists above
    else:
        webbrowser.open(target)


_YT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    "Accept-Language": "en-US,en;q=0.8",
}


def _youtube_video_ids(query: str, limit: int = 8) -> List[str]:
    """Video ids of the top YouTube results for *query*, best first."""
    try:
        import httpx

        response = httpx.get(
            "https://www.youtube.com/results",
            params={"search_query": query},
            headers=_YT_HEADERS,
            timeout=6.0,
            follow_redirects=True,
        )
    except Exception:
        logger.debug("YouTube lookup failed", exc_info=True)
        return []
    ids: List[str] = []
    for match in re.finditer(r'"videoId":"([A-Za-z0-9_-]{11})"', response.text):
        if match.group(1) not in ids:
            ids.append(match.group(1))
            if len(ids) >= limit:
                break
    return ids


def _first_youtube_video(query: str) -> Optional[str]:
    """Watch URL of the top YouTube result for *query*, or None."""
    ids = _youtube_video_ids(query, limit=1)
    return f"https://www.youtube.com/watch?v={ids[0]}" if ids else None


def _find_embeddable(query: str) -> Optional[Dict[str, str]]:
    """First result that may be played inside another page.

    Many official music videos forbid embedding. YouTube's oEmbed endpoint
    answers 200 only for videos that allow it, so it doubles as the check.
    """
    import httpx

    for video_id in _youtube_video_ids(query):
        try:
            response = httpx.get(
                "https://www.youtube.com/oembed",
                params={
                    "url": f"https://www.youtube.com/watch?v={video_id}",
                    "format": "json",
                },
                headers=_YT_HEADERS,
                timeout=5.0,
            )
        except Exception:
            continue
        if response.status_code == 200:
            try:
                title = str(response.json().get("title") or query)
            except ValueError:
                title = query
            return {"video_id": video_id, "title": title}
    return None


_AUDIO_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
}


def _music_dir() -> Path:
    """The user's own music for Jarvis: drop audio files here."""
    from openjarvis.core.config import DEFAULT_CONFIG_DIR

    path = Path(DEFAULT_CONFIG_DIR) / "music"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _library() -> List[Path]:
    return sorted(
        f
        for f in _music_dir().iterdir()
        if f.is_file() and f.suffix.lower() in _AUDIO_TYPES
    )


def _words(text: str) -> List[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def _find_local(query: str, prefer: str = "") -> Optional[Path]:
    """A file from the music folder matching *query*, or the preferred one."""
    files = _library()
    if prefer:
        wanted = "".join(_words(prefer))
        for f in files:
            if "".join(_words(f.stem)).startswith(wanted):
                return f
    needed = [w for w in _words(query) if w not in ("the", "by", "song", "play")]
    if not needed:
        return None
    for f in files:
        name = _words(f.stem)
        if all(word in name for word in needed):
            return f
    return None


@hud_router.get("/library")
async def hud_library() -> Dict[str, Any]:
    """Audio files in the user's Jarvis music folder."""
    return {
        "folder": str(_music_dir()),
        "tracks": [{"file": f.name, "title": f.stem} for f in _library()],
    }


@hud_router.get("/library/{name}")
async def hud_library_file(name: str) -> FileResponse:
    """Serve one audio file from the music folder."""
    folder = _music_dir().resolve()
    target = (folder / name).resolve()
    if (
        target.parent != folder
        or not target.is_file()
        or target.suffix.lower() not in _AUDIO_TYPES
    ):
        raise HTTPException(status_code=404, detail="No such track")
    return FileResponse(target, media_type=_AUDIO_TYPES[target.suffix.lower()])


@hud_router.get("/music")
async def hud_music(q: str = "", prefer: str = "") -> Dict[str, Any]:
    """Find something to play: the user's own files first, then YouTube."""
    query = q.strip()
    local = await asyncio.to_thread(_find_local, query, prefer.strip())
    if local is not None:
        return {"ok": True, "file": local.name, "title": local.stem}
    if not query:
        return {"ok": False, "message": "Nothing to play"}
    found = await asyncio.to_thread(_find_embeddable, query)
    if found is None:
        return {
            "ok": False,
            "message": f"I could not find a playable version of {query}",
        }
    return {"ok": True, **found}


_KEYS_TEMPLATE = "# Brain keys for Jarvis. Remove the # in front of a line and paste your key after the = sign.\n# Save this file, then press Reload brains in Jarvis settings.\n#\n# Google Gemini (free tier): get a key at https://aistudio.google.com/apikey\n# GEMINI_API_KEY=\n#\n# OpenRouter (has free models, including DeepSeek): https://openrouter.ai/keys\n# OPENROUTER_API_KEY=\n#\n# DeepSeek direct (paid, very cheap): https://platform.deepseek.com/api_keys\n# DEEPSEEK_API_KEY=\n#\n# OpenAI (paid): https://platform.openai.com/api-keys\n# OPENAI_API_KEY=\n"  # noqa: E501


def _spotify_track(query: str) -> Optional[str]:
    """Spotify track id for *query*, found with a plain web search (no account)."""
    try:
        from ddgs import DDGS

        results = DDGS().text(f"open.spotify.com track {query}", max_results=8)
    except Exception:
        logger.debug("Spotify track lookup failed", exc_info=True)
        return None
    for result in results or []:
        match = re.search(
            r"open\.spotify\.com/(?:intl-[a-z]+/)?track/([A-Za-z0-9]{22})",
            str(result.get("href", "")),
        )
        if match:
            return match.group(1)
    return None


def _perform(action: HudAction) -> str:
    kind = action.type.strip().lower()
    value = action.value.strip()

    if kind == "open":
        url = value if "://" in value else f"https://{value}"
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("Only http and https addresses can be opened")
        webbrowser.open(url)
        return f"Opened {parsed.netloc}"

    if kind == "search":
        if not value:
            raise ValueError("Nothing to search for")
        webbrowser.open(
            "https://www.google.com/search?q=" + urllib.parse.quote_plus(value)
        )
        return f"Searched the web for {value}"

    if kind == "youtube":
        if not value:
            raise ValueError("Nothing to search for")
        webbrowser.open(
            "https://www.youtube.com/results?search_query="
            + urllib.parse.quote_plus(value)
        )
        return f"Searched YouTube for {value}"

    if kind == "volume":
        return hud_audio.set_volume(value or "up")

    if kind == "brightness":
        return hud_audio.set_brightness(value or "up")

    if kind == "remember":
        return hud_memory.remember(value)

    if kind == "forget":
        return hud_memory.forget(value)

    if kind == "memory_folder":
        if sys.platform != "win32":
            raise ValueError("Opening folders is only set up for Windows")
        _open_target(str(hud_memory.memory_dir()))
        return "Opened Jarvis's memory folder"

    if kind == "scroll":
        if sys.platform != "win32":
            raise ValueError("Scrolling is only set up for Windows")
        key = {"down": 0x22, "up": 0x21, "top": 0x24, "bottom": 0x23}.get(
            value.strip().lower() or "down"
        )
        if key is None:
            raise ValueError(f"I cannot scroll '{value}'")
        _press_key(key)
        return f"Scrolled {value or 'down'}"

    if kind == "keys_file":
        if sys.platform != "win32":
            raise ValueError("Opening the keys file is only set up for Windows")
        from openjarvis.core.config import DEFAULT_CONFIG_DIR

        keys = Path(DEFAULT_CONFIG_DIR) / "cloud-keys.env"
        if not keys.exists():
            # Prefer the documented template shipped with the source checkout.
            example = Path(__file__).resolve().parents[3] / "configs"
            example = example / "cloud-keys.env.example"
            template = (
                example.read_text(encoding="utf-8")
                if example.is_file()
                else _KEYS_TEMPLATE
            )
            keys.write_text(template, encoding="utf-8")
        subprocess.Popen(["notepad.exe", str(keys)], close_fds=True)  # noqa: S603, S607
        return "Opened your brain keys file in Notepad"

    if kind == "music_folder":
        if sys.platform != "win32":
            raise ValueError("Opening folders is only set up for Windows")
        _open_target(str(_music_dir()))
        return "Opened your Jarvis music folder"

    if kind == "play":
        if not value:
            raise ValueError("Nothing to play")
        url = _first_youtube_video(value)
        webbrowser.open(
            url
            or "https://www.youtube.com/results?search_query="
            + urllib.parse.quote_plus(value)
        )
        return f"Playing {value} on YouTube" if url else f"Searched YouTube for {value}"

    if kind == "spotify":
        if sys.platform != "win32":
            raise ValueError("Spotify control is only set up for Windows")
        if value:
            # Opening a track link makes the Spotify app start playing it.
            track = _spotify_track(value)
            if track:
                _open_target("spotify:track:" + track)
                return f"Playing {value} in Spotify"
            _open_target("spotify:search:" + urllib.parse.quote(value))
            return (
                f"Could not find that exact track; opened a Spotify search for {value}"
            )
        _open_target("spotify:")
        return "Opened Spotify"

    if kind == "media":
        if sys.platform != "win32":
            raise ValueError("Media keys are only set up for Windows")
        key = value.lower().replace(" ", "_").replace("-", "_")
        key = {
            "pause": "play_pause",
            "play": "play_pause",
            "skip": "next",
            "back": "previous",
            "prev": "previous",
        }.get(key, key)
        if key not in _MEDIA_KEYS:
            raise ValueError(f"Unknown media key: {value}")
        _press_key(_MEDIA_KEYS[key], times=3 if key.startswith("volume") else 1)
        return f"Media: {key.replace('_', ' ')}"

    if kind == "app":
        target = _APPS.get(value.lower())
        if target is None:
            raise ValueError(f"{value} is not on the list of apps I may open")
        if sys.platform != "win32":
            raise ValueError("Launching apps is only set up for Windows")
        if target.endswith(":") or ":" in target:
            _open_target(target)
        else:
            exe = shutil.which(target)
            if exe is None:
                raise ValueError(f"{value} is not installed")
            subprocess.Popen([exe], close_fds=True)  # noqa: S603 - fixed allowlist
        return f"Opened {value}"

    raise ValueError(f"Unknown action: {action.type}")


class HudTurn(BaseModel):
    user: str
    assistant: str


class HudDuck(BaseModel):
    on: bool


@hud_router.get("/memory")
async def hud_memory_read() -> Dict[str, Any]:
    """What Jarvis remembers: saved facts and the latest exchanges."""
    return {
        "folder": str(hud_memory.memory_dir()),
        "facts": hud_memory.facts(),
        "recent": hud_memory.recent(),
    }


@hud_router.post("/memory/turn")
async def hud_memory_turn(turn: HudTurn) -> Dict[str, Any]:
    """Append one exchange to the conversation log."""
    await asyncio.to_thread(hud_memory.log_turn, turn.user, turn.assistant)
    return {"ok": True}


@hud_router.post("/duck")
async def hud_duck(request: HudDuck) -> Dict[str, Any]:
    """Turn every other app down while Jarvis listens, or back up after."""
    changed = await asyncio.to_thread(hud_audio.duck, request.on)
    return {"ok": True, "changed": changed}


@hud_router.get("/audio")
async def hud_audio_state() -> Dict[str, Any]:
    """Is some other app (music, a video) making sound right now?"""
    return {"playing": await asyncio.to_thread(hud_audio.others_playing)}


@hud_router.post("/action")
async def hud_action(action: HudAction) -> Dict[str, Any]:
    """Carry out one allowlisted desktop action requested by the assistant."""
    try:
        message = await asyncio.to_thread(_perform, action)
    except ValueError as exc:
        return {"ok": False, "message": str(exc)}
    except Exception as exc:
        logger.warning("HUD action %s failed: %s", action.type, exc)
        return {"ok": False, "message": f"That did not work: {exc}"}
    return {"ok": True, "message": message}


__all__ = ["hud_router"]
