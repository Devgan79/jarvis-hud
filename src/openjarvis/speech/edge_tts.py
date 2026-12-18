"""Edge TTS backend -- Microsoft Edge's online neural voices, free and keyless.

Requires the ``edge-tts`` package: ``pip install edge-tts``.

This is a cloud backend: the text being spoken is sent to Microsoft's speech
service, the same one the Edge browser's "Read aloud" uses. It needs no API key
and no local model, which makes it the practical voice for machines too small
to run Kokoro. Use Kokoro instead when speech must stay on the device.
"""

from __future__ import annotations

import asyncio
import io
import logging
import wave
from typing import List

from openjarvis.core.registry import TTSRegistry
from openjarvis.speech.tts import TTSBackend, TTSResult

logger = logging.getLogger(__name__)

_DEFAULT_VOICE_ID = "en-GB-RyanNeural"
_SAMPLE_RATE = 24000

# A short, curated list. The service offers hundreds of voices; these are the
# English ones that suit an assistant. Any valid Edge voice name is accepted.
_VOICES = [
    "en-GB-RyanNeural",
    "en-GB-ThomasNeural",
    "en-GB-SoniaNeural",
    "en-GB-LibbyNeural",
    "en-US-GuyNeural",
    "en-US-ChristopherNeural",
    "en-US-AriaNeural",
    "en-US-JennyNeural",
    "en-IN-PrabhatNeural",
    "en-IN-NeerjaNeural",
    "en-AU-WilliamNeural",
]


def _rate_for(speed: float) -> str:
    """Translate a speed multiplier (1.0 = normal) to Edge's percent syntax."""
    percent = int(round((max(0.5, min(2.0, speed)) - 1.0) * 100))
    return f"{percent:+d}%"


async def _collect_mp3(text: str, voice: str, rate: str, pitch: str) -> bytes:
    import edge_tts

    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    audio = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
    return bytes(audio)


def _mp3_to_wav(mp3: bytes) -> bytes:
    """Decode MP3 to 16-bit mono WAV with PyAV."""
    import av

    pcm = bytearray()
    with av.open(io.BytesIO(mp3)) as container:
        resampler = av.AudioResampler(format="s16", layout="mono", rate=_SAMPLE_RATE)
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame):
                pcm.extend(out.to_ndarray().tobytes())
        for out in resampler.resample(None):
            pcm.extend(out.to_ndarray().tobytes())

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(_SAMPLE_RATE)
        wav.writeframes(bytes(pcm))
    return buffer.getvalue()


@TTSRegistry.register("edge_tts")
class EdgeTTSBackend(TTSBackend):
    """Microsoft Edge online neural voices. Free, no API key."""

    backend_id = "edge_tts"
    supports_pitch = True

    def synthesize(
        self,
        text: str,
        *,
        voice_id: str = "",
        speed: float = 1.0,
        output_format: str = "mp3",
        pitch_hz: float = 0.0,
    ) -> TTSResult:
        voice = voice_id or _DEFAULT_VOICE_ID
        # Called from a worker thread (asyncio.to_thread), which has no running
        # loop, so a private loop per utterance is safe.
        pitch = f"{int(round(pitch_hz)):+d}Hz"
        mp3 = asyncio.run(_collect_mp3(text, voice, _rate_for(speed), pitch))
        if not mp3:
            raise RuntimeError("Edge TTS returned no audio")

        audio, fmt = mp3, "mp3"
        if output_format == "wav":
            try:
                audio, fmt = _mp3_to_wav(mp3), "wav"
            except Exception:
                # Browsers sniff the container, so MP3 still plays.
                logger.debug("MP3 to WAV conversion failed", exc_info=True)

        return TTSResult(
            audio=audio,
            format=fmt,
            voice_id=voice,
            sample_rate=_SAMPLE_RATE,
            metadata={"backend": "edge_tts"},
        )

    def available_voices(self) -> List[str]:
        return list(_VOICES)

    def health(self) -> bool:
        try:
            import edge_tts  # noqa: F401
        except ImportError:
            return False
        return True


__all__ = ["EdgeTTSBackend"]
