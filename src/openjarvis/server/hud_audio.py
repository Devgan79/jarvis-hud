"""Volume, brightness and "ducking" for the HUD (Windows).

Ducking is what lets Jarvis hear you over music: when it wakes, every other
app's sound is turned down, and it is restored once the exchange is over.
Jarvis's own window is never ducked, so its voice stays at full volume.
"""

from __future__ import annotations

import atexit
import logging
import subprocess
import sys
import threading
from typing import Any, Dict, List

logger = logging.getLogger(__name__)

_DUCK_TO = 0.12  # fraction of each app's own volume while Jarvis listens
_STEP = 0.1
_lock = threading.Lock()
# pid -> volume before ducking
_ducked: Dict[int, float] = {}


def _com() -> None:
    """COM must be initialised on every worker thread that touches audio."""
    import comtypes

    comtypes.CoInitialize()


def _other_sessions() -> List[Any]:
    """Audio sessions of every app except the Jarvis window itself."""
    from pycaw.pycaw import AudioUtilities

    sessions = []
    for session in AudioUtilities.GetAllSessions():
        process = session.Process
        if process is None:  # system sounds
            continue
        try:
            if "JarvisHUD" in " ".join(process.cmdline()):
                continue
        except Exception:
            pass
        sessions.append(session)
    return sessions


def others_playing() -> bool:
    """True when some other app is making sound right now (music, a video)."""
    if sys.platform != "win32":
        return False
    try:
        _com()
        from pycaw.pycaw import IAudioMeterInformation

        for session in _other_sessions():
            meter = session._ctl.QueryInterface(IAudioMeterInformation)
            if meter.GetPeakValue() > 0.01:
                return True
    except Exception:
        logger.debug("Audio activity check failed", exc_info=True)
    return bool(_ducked)


def duck(on: bool) -> int:
    """Turn other apps down (or back up). Returns how many apps were changed."""
    if sys.platform != "win32":
        return 0
    changed = 0
    with _lock:
        try:
            _com()
            for session in _other_sessions():
                pid = session.Process.pid
                volume = session.SimpleAudioVolume
                if on:
                    if pid not in _ducked:
                        _ducked[pid] = volume.GetMasterVolume()
                        volume.SetMasterVolume(_ducked[pid] * _DUCK_TO, None)
                        changed += 1
                elif pid in _ducked:
                    volume.SetMasterVolume(_ducked.pop(pid), None)
                    changed += 1
            if not on:
                _ducked.clear()
        except Exception:
            logger.warning("Ducking failed", exc_info=True)
    return changed


def _endpoint() -> Any:
    from pycaw.pycaw import AudioUtilities

    speakers = AudioUtilities.GetSpeakers()
    endpoint = getattr(speakers, "EndpointVolume", None)
    if endpoint is not None:
        return endpoint
    from ctypes import POINTER, cast

    from comtypes import CLSCTX_ALL
    from pycaw.pycaw import IAudioEndpointVolume

    interface = speakers.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
    return cast(interface, POINTER(IAudioEndpointVolume))


def set_volume(spec: str) -> str:
    """``up``, ``down``, ``mute``, ``unmute``, ``max`` or a number 0-100."""
    if sys.platform != "win32":
        raise ValueError("Volume control is only set up for Windows")
    _com()
    endpoint = _endpoint()
    word = spec.strip().lower().rstrip("%")
    current = endpoint.GetMasterVolumeLevelScalar()
    if word in ("mute", "off"):
        endpoint.SetMute(1, None)
        return "Sound muted"
    if word in ("unmute", "on"):
        endpoint.SetMute(0, None)
        return f"Sound back on at {round(current * 100)} percent"
    if word in ("up", "higher", "louder", "increase"):
        target = current + _STEP
    elif word in ("down", "lower", "quieter", "decrease"):
        target = current - _STEP
    elif word in ("max", "full"):
        target = 1.0
    else:
        try:
            target = float(word) / 100
        except ValueError as exc:
            raise ValueError(f"I do not understand the volume '{spec}'") from exc
    target = max(0.0, min(1.0, target))
    endpoint.SetMute(0, None)
    endpoint.SetMasterVolumeLevelScalar(target, None)
    return f"Volume at {round(target * 100)} percent"


def _powershell(script: str) -> str:
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    result = subprocess.run(  # noqa: S603 - fixed script, numbers only
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True,
        text=True,
        timeout=15,
        creationflags=flags,
        check=False,
    )
    return result.stdout.strip()


def set_brightness(spec: str) -> str:
    """``up``, ``down``, ``max``, ``min`` or a number 0-100 (laptop screen)."""
    if sys.platform != "win32":
        raise ValueError("Brightness control is only set up for Windows")
    reading = _powershell(
        "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness)"
        ".CurrentBrightness"
    )
    try:
        current = int(reading.splitlines()[0])
    except (ValueError, IndexError) as exc:
        raise ValueError("This screen does not allow brightness control") from exc
    word = spec.strip().lower().rstrip("%")
    if word in ("up", "higher", "brighter", "increase"):
        target = current + 20
    elif word in ("down", "lower", "dimmer", "decrease"):
        target = current - 20
    elif word in ("max", "full"):
        target = 100
    elif word in ("min", "lowest"):
        target = 5
    else:
        try:
            target = int(float(word))
        except ValueError as exc:
            raise ValueError(f"I do not understand the brightness '{spec}'") from exc
    target = max(0, min(100, target))
    _powershell(
        "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods"
        " | Invoke-CimMethod -MethodName WmiSetBrightness"
        f" -Arguments @{{Timeout=1; Brightness={int(target)}}} | Out-Null"
    )
    return f"Brightness at {target} percent"


def _restore() -> None:
    try:
        duck(False)
    except Exception:
        pass


atexit.register(_restore)

__all__ = ["duck", "others_playing", "set_brightness", "set_volume"]
