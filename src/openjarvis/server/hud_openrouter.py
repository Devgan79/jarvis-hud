"""Cloud brains for the HUD: Groq, Google Gemini and OpenRouter's free models.

All three speak the OpenAI chat format, so one streamer serves them. Keys are
read from the environment or from ``~/.openjarvis/cloud-keys.env`` and are
never returned by any endpoint. Also: a natural voice (Fish Audio, through
OpenRouter).

Brain ids look like ``or:<provider>::<model>``; a bare ``or:<model>`` means
OpenRouter. ``or:auto`` tries them in order and uses the first that answers.
"""

from __future__ import annotations

import io
import json
import logging
import os
import time
import wave
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

import httpx

logger = logging.getLogger(__name__)

BRAIN_PREFIX = "or:"
AUTO_BRAIN = BRAIN_PREFIX + "auto"
VOICE_PREFIX = "openrouter:"
TTS_MODEL = "fish-audio/s2.1-pro-free:free"
_PCM_RATE = 44100

_PROVIDERS: Dict[str, Dict[str, Any]] = {
    "groq": {
        "label": "Groq",
        "key": "GROQ_API_KEY",
        "base": "https://api.groq.com/openai/v1",
        "models": [
            ("openai/gpt-oss-120b", "GPT-OSS 120B"),
            ("qwen/qwen3.8-27b", "Qwen 3.8 27B"),
            ("openai/gpt-oss-20b", "GPT-OSS 20B"),
        ],
        "extra": {"reasoning_effort": "low"},
    },
    "gemini": {
        "label": "Gemini",
        "key": "GEMINI_API_KEY",
        "base": "https://generativelanguage.googleapis.com/v1beta/openai",
        "models": [
            ("gemini-3.8-flash", "3.8 Flash"),
            ("gemini-flash-latest", "Flash (latest)"),
            ("gemini-flash-lite-latest", "Flash Lite"),
        ],
        "extra": {"reasoning_effort": "low"},
    },
    "openrouter": {
        "label": "OpenRouter",
        "key": "OPENROUTER_API_KEY",
        "base": "https://openrouter.ai/api/v1",
        "models": [],  # discovered: the free catalogue changes often
        # Spoken replies need the answer, not the model's private reasoning.
        "extra": {"reasoning": {"enabled": False}},
    },
}

# OpenRouter free models shown first when available.
_PREFERRED = (
    "inclusionai/ling-3.2-flash:free",
    "deepseek/",
    "google/gemini",
    "google/gemma",
    "meta-llama/",
    "qwen/",
    "mistralai/",
)
_MAX_OPENROUTER = 6
_models_cache: tuple[float, List[Dict[str, str]]] = (0.0, [])
# Free tiers get rate-limited often; remember which models to skip for a while.
_COOLDOWN_SECONDS = 90
_cooling: Dict[str, float] = {}
# The model that answered last time is tried first next time.
_last_good = ""


def api_key(name: str = "OPENROUTER_API_KEY") -> str:
    key = os.environ.get(name, "").strip()
    if key:
        return key
    try:
        from openjarvis.core.config import DEFAULT_CONFIG_DIR

        path = Path(DEFAULT_CONFIG_DIR) / "cloud-keys.env"
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if line.startswith(name + "="):
                return line.split("=", 1)[1].strip()
    except OSError:
        pass
    return ""


def _split(brain: str) -> tuple[str, str]:
    """``or:groq::model`` -> ("groq", "model"); ``or:model`` -> openrouter."""
    rest = brain[len(BRAIN_PREFIX) :]
    if "::" in rest:
        provider, model = rest.split("::", 1)
        if provider in _PROVIDERS:
            return provider, model
    return "openrouter", rest


def _openrouter_free() -> List[tuple[str, str]]:
    try:
        data = (
            httpx.get("https://openrouter.ai/api/v1/models", timeout=10.0)
            .json()
            .get("data", [])
        )
    except Exception:
        logger.warning("Could not list OpenRouter models", exc_info=True)
        return []
    free = []
    for model in data:
        model_id = str(model.get("id", ""))
        modality = str(model.get("architecture", {}).get("modality", ""))
        if model_id.endswith(":free") and modality.endswith("->text"):
            free.append((model_id, str(model.get("name") or model_id)))

    def rank(item: tuple[str, str]) -> int:
        for index, prefix in enumerate(_PREFERRED):
            if item[0].startswith(prefix):
                return index
        return len(_PREFERRED)

    free.sort(key=rank)
    return free[:_MAX_OPENROUTER]


def free_brains() -> List[Dict[str, str]]:
    """Every cloud brain with a key configured, fastest provider first."""
    global _models_cache
    cached_at, cached = _models_cache
    if cached and time.time() - cached_at < 3600:
        return cached

    brains: List[Dict[str, str]] = []
    for provider, spec in _PROVIDERS.items():
        if not api_key(spec["key"]):
            continue
        if provider == "openrouter":
            for model_id, name in _openrouter_free():
                brains.append(
                    {
                        "id": BRAIN_PREFIX + model_id,
                        "label": name.replace(" (free)", "") + " (OpenRouter free)",
                        "kind": "openrouter",
                    }
                )
        else:
            for model_id, name in spec["models"]:
                brains.append(
                    {
                        "id": f"{BRAIN_PREFIX}{provider}::{model_id}",
                        "label": f"{spec['label']} {name}",
                        "kind": "openrouter",
                    }
                )
    if brains:
        brains.insert(
            0,
            {
                "id": AUTO_BRAIN,
                "label": "Cloud auto-pick (first one that answers)",
                "kind": "openrouter",
            },
        )
        _models_cache = (time.time(), brains)
    return brains


def _chunk(text: str) -> str:
    payload = {"choices": [{"index": 0, "delta": {"content": text}}]}
    return f"data: {json.dumps(payload)}\n\n"


def stream_chat(
    brain: str, system: str, messages: List[Dict[str, str]]
) -> Iterator[str]:
    """Stream a reply. ``or:auto`` uses the first brain that answers."""
    global _last_good
    if brain != AUTO_BRAIN:
        yield from _stream_one(brain, system, messages)
        return
    candidates = [b["id"] for b in free_brains() if b["id"] != AUTO_BRAIN]
    if _last_good in candidates:
        candidates.remove(_last_good)
        candidates.insert(0, _last_good)
    now = time.time()
    for candidate in candidates:
        if _cooling.get(candidate, 0) > now:
            continue
        answered = False
        for chunk in _stream_one(candidate, system, messages):
            answered = True
            yield chunk
        if answered:
            _last_good = candidate
            return
        _cooling[candidate] = time.time() + _COOLDOWN_SECONDS


# Brains that can look at a picture, best first.
_VISION = (
    "or:groq::qwen/qwen3.8-27b",
    "or:inclusionai/ling-3.2-flash:free",
    "or:google/gemma-4-31b-it:free",
    "or:google/gemma-4-26b-a4b-it:free",
    # Gemini sees best but has been slow to answer; it is the fallback.
    "or:gemini::gemini-3.8-flash",
    "or:gemini::gemini-flash-latest",
)


def stream_vision(
    system: str, messages: List[Dict[str, str]], jpeg: bytes
) -> Iterator[str]:
    """Answer a question about a screenshot with the first brain that can see."""
    import base64

    encoded = base64.b64encode(jpeg).decode("ascii")
    now = time.time()
    for candidate in _VISION:
        if _cooling.get(candidate, 0) > now:
            continue
        answered = False
        for chunk in _stream_one(candidate, system, messages, encoded):
            answered = True
            yield chunk
        if answered:
            return
        _cooling[candidate] = time.time() + _COOLDOWN_SECONDS


def _with_image(messages: List[Dict[str, str]], image_b64: str) -> List[Dict[str, Any]]:
    if not image_b64 or not messages:
        return list(messages)
    *earlier, last = messages
    return [
        *earlier,
        {
            "role": last["role"],
            "content": [
                {"type": "text", "text": last["content"]},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"},
                },
            ],
        },
    ]


def _stream_one(
    brain: str, system: str, messages: List[Dict[str, str]], image_b64: str = ""
) -> Iterator[str]:
    """Stream one model's reply as OpenAI-style SSE chunks.

    Yields nothing when the model fails or is rate-limited, which callers read
    as "no answer" and move on.
    """
    provider, model = _split(brain)
    spec = _PROVIDERS[provider]
    key = api_key(spec["key"])
    if not key:
        return
    body = {
        "model": model,
        "stream": True,
        "max_tokens": 900,
        "temperature": 0.75,
        "messages": [
            {"role": "system", "content": system},
            *_with_image(messages, image_b64),
        ],
        **spec["extra"],
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    try:
        with httpx.stream(
            "POST",
            f"{spec['base']}/chat/completions",
            headers=headers,
            json=body,
            timeout=httpx.Timeout(25.0, connect=8.0),
        ) as response:
            if response.status_code != 200:
                detail = response.read().decode("utf-8", "replace")[:200]
                logger.warning(
                    "%s %s for %s: %s", provider, response.status_code, model, detail
                )
                return
            for line in response.iter_lines():
                if not line.startswith("data: "):
                    continue
                data = line[6:]
                if data == "[DONE]":
                    break
                try:
                    event = json.loads(data)
                except ValueError:
                    continue
                if isinstance(event, dict) and event.get("error"):
                    logger.warning("%s stream error: %s", provider, event["error"])
                    return
                choices = (
                    event.get("choices") if isinstance(event, dict) else None
                ) or [{}]
                text = (choices[0].get("delta") or {}).get("content")
                if text:
                    yield _chunk(text)
    except httpx.HTTPError as exc:
        logger.warning("%s request failed: %s", provider, exc)


# Fish Audio voices from its public library (fish.audio). Without a fixed
# voice, Fish picks a different random speaker on every request, so the HUD
# always sends one of these. Generic voices only: no imitations of real people.
FISH_VOICES: List[Dict[str, str]] = [
    {
        "ref": "d33bd87d47a04c2eada3c5438047e32d",
        "name": "British Narrator",
        "gender": "Male",
    },
    {"ref": "bf322df2096a46f18c579d0baa36f41d", "name": "Adrian", "gender": "Male"},
    {
        "ref": "4ded85577e3243dcae310903d0ae75cc",
        "name": "British Teacher",
        "gender": "Male",
    },
    {"ref": "alloy", "name": "Alloy", "gender": "Male"},
]
_FISH_DEFAULT = FISH_VOICES[0]["ref"]
_FISH_PREFIX = VOICE_PREFIX + "fish:"
# The free tier answers "429 too many requests" once its quota is used up.
# After one, stay on the backup voice for a while instead of flipping between
# Fish and the backup on every sentence.
_FISH_COOLDOWN_SECONDS = 120
_fish_resting_until = 0.0


def fish_reference(voice_id: str) -> str:
    """Fish reference for a HUD voice id. Old ids get the default voice."""
    if voice_id.startswith(_FISH_PREFIX):
        return voice_id[len(_FISH_PREFIX) :] or _FISH_DEFAULT
    return _FISH_DEFAULT


def synthesize_wav(text: str, voice_id: str = "") -> Optional[bytes]:
    """Speak *text* with Fish Audio through OpenRouter. None on any failure."""
    global _fish_resting_until
    key = api_key()
    if not key or time.time() < _fish_resting_until:
        return None
    body = {
        "model": TTS_MODEL,
        "input": text,
        "response_format": "pcm",
        "voice": fish_reference(voice_id),
    }
    response = None
    for attempt in range(2):
        try:
            response = httpx.post(
                "https://openrouter.ai/api/v1/audio/speech",
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                },
                json=body,
                timeout=45.0,
            )
        except httpx.HTTPError as exc:
            logger.warning("OpenRouter speech failed: %s", exc)
            return None
        if response.status_code != 429 or attempt:
            break
        time.sleep(1.5)  # a short burst limit often clears straight away
    if response is None or response.status_code != 200 or not response.content:
        status = response.status_code if response is not None else "no response"
        logger.warning("OpenRouter speech %s", status)
        if status == 429:
            _fish_resting_until = time.time() + _FISH_COOLDOWN_SECONDS
        return None
    rate = _PCM_RATE
    content_type = response.headers.get("content-type", "")
    if "rate=" in content_type:
        try:
            rate = int(content_type.split("rate=")[1].split(";")[0])
        except ValueError:
            pass
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(response.content)
    return buffer.getvalue()


def voice_options() -> List[Dict[str, Any]]:
    """The Fish voices, for the HUD's voice picker. Empty without a key."""
    if not api_key():
        return []
    return [
        {
            "id": _FISH_PREFIX + voice["ref"],
            "name": f"{voice['name']} (Fish Audio)",
            "gender": voice["gender"],
            "locale": "en-AI",
            "natural": True,
        }
        for voice in FISH_VOICES
    ]


__all__ = [
    "AUTO_BRAIN",
    "BRAIN_PREFIX",
    "VOICE_PREFIX",
    "api_key",
    "free_brains",
    "stream_chat",
    "synthesize_wav",
    "voice_options",
    "fish_reference",
]
