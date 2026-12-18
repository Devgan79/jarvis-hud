"""Free live information for the HUD, with no API keys.

Models without their own web access get fresh facts handed to them: Jarvis
looks things up first and attaches what it found to the question.

* where you are -- ip-api.com (country and city of this connection)
* headlines     -- Google News RSS for that country
* weather       -- wttr.in
* unread email  -- your own mailbox, over IMAP (only when you ask)
* anything else that sounds current -- DuckDuckGo (the ``ddgs`` package)
"""

from __future__ import annotations

import email as email_lib
import imaplib
import json
import logging
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime
from email.header import decode_header, make_header
from pathlib import Path
from typing import Dict, List

import httpx

logger = logging.getLogger(__name__)

_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
_NEWS = re.compile(r"\b(news|headlines?|what'?s happening|current events)\b", re.I)
_WEATHER = re.compile(r"\b(weather|temperature|forecast|rain(ing)?|umbrella)\b", re.I)
_MAIL = re.compile(r"\b(e-?mails?|inbox|unread)\b", re.I)
_LOOKUP = re.compile(
    r"\b(search|look up|google|find out|latest|today'?s|right now|currently|"
    r"this week|recent(ly)?|price of|stock|score|who won|who is the|"
    r"when is|release date|20[2-9]\d)\b",
    re.I,
)
_CITY_IN_TEXT = re.compile(
    r"\b(?:weather|forecast|temperature)\b.*?\b(?:in|for|at)\s+([A-Z][\w .'-]{2,40})"
)
_CITY_IN_PROMPT = re.compile(r"They live in ([^.\n]{2,60})\.")

# Google News edition language per country; anything else gets English.
_NEWS_LANGUAGE = {
    "DE": "de", "AT": "de", "CH": "de", "FR": "fr", "ES": "es", "IT": "it",
    "NL": "nl", "PT": "pt-PT", "BR": "pt-BR", "PL": "pl", "SE": "sv", "JP": "ja",
}  # fmt: skip
_location_cache: tuple[float, Dict[str, str]] = (0.0, {})


def location() -> Dict[str, str]:
    """Country and city of this internet connection. Cached for six hours."""
    global _location_cache
    cached_at, cached = _location_cache
    if cached and time.time() - cached_at < 6 * 3600:
        return cached
    try:
        data = httpx.get("http://ip-api.com/json", timeout=6.0).json()
        found = {
            "country": str(data.get("country") or ""),
            "code": str(data.get("countryCode") or ""),
            "city": str(data.get("city") or ""),
        }
    except Exception:
        logger.debug("Location lookup failed", exc_info=True)
        return cached
    if found["code"]:
        _location_cache = (time.time(), found)
    return found


def _headlines(topic: str = "", limit: int = 5) -> List[str]:
    code = location().get("code") or "US"
    language = _NEWS_LANGUAGE.get(code, "en")
    region = f"hl={language}&gl={code}&ceid={code}:{language.split('-')[0]}"
    base = "https://news.google.com/rss"
    url = (
        f"{base}/search?q={urllib.parse.quote_plus(topic)}&{region}"
        if topic
        else f"{base}?{region}"
    )
    try:
        xml = httpx.get(url, headers=_UA, timeout=8.0, follow_redirects=True).text
        root = ET.fromstring(xml)
    except Exception:
        logger.debug("News lookup failed", exc_info=True)
        return []
    titles = []
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        if title:
            titles.append(title)
        if len(titles) >= limit:
            break
    return titles


def _weather(city: str) -> str:
    try:
        data = httpx.get(
            f"https://wttr.in/{urllib.parse.quote(city)}",
            params={"format": "j1"},
            headers=_UA,
            timeout=8.0,
        ).json()
        now = data["current_condition"][0]
        today = data["weather"][0]
        return (
            f"{city}: {now['weatherDesc'][0]['value']}, {now['temp_C']} C now "
            f"(feels like {now['FeelsLikeC']} C), humidity {now['humidity']}%. "
            f"Today {today['mintempC']} to {today['maxtempC']} C."
        )
    except Exception:
        logger.debug("Weather lookup failed", exc_info=True)
        return ""


def _web(query: str, limit: int = 4) -> List[str]:
    try:
        from ddgs import DDGS

        results = DDGS().text(query, max_results=limit)
    except Exception:
        logger.debug("Web search failed", exc_info=True)
        return []
    lines = []
    for result in results or []:
        title = str(result.get("title", "")).strip()
        body = str(result.get("body", "")).strip()
        if title or body:
            lines.append(f"{title}: {body}"[:320])
    return lines


def _decode(value: str) -> str:
    try:
        return str(make_header(decode_header(value or ""))).strip()
    except Exception:
        return (value or "").strip()


def unread_today(limit: int = 20) -> List[str]:
    """Sender and subject of today's unread emails. Never marks them read."""
    from openjarvis.core.config import DEFAULT_CONFIG_DIR

    path = Path(DEFAULT_CONFIG_DIR) / "connectors" / "gmail_imap.json"
    try:
        account = json.loads(path.read_text(encoding="utf-8"))
        host = account.get("imap_host") or "imap.gmail.com"
        port = int(account.get("imap_port") or 993)
        client = imaplib.IMAP4_SSL(host, port, timeout=20)
    except Exception:
        logger.debug("Mailbox not available", exc_info=True)
        return []
    lines: List[str] = []
    try:
        client.login(account["email"], account["password"])
        client.select("INBOX", readonly=True)
        since = datetime.now().strftime("%d-%b-%Y")
        _, found = client.search(None, "UNSEEN", "SINCE", since)
        ids = found[0].split()[-limit:]
        for message_id in reversed(ids):
            _, data = client.fetch(
                message_id, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])"
            )
            if not data or not isinstance(data[0], tuple):
                continue
            header = email_lib.message_from_bytes(data[0][1])
            sender = _decode(header.get("From", "")).split("<")[0].strip(' "')
            subject = _decode(header.get("Subject", "")) or "(no subject)"
            lines.append(f"{sender or 'Unknown sender'}: {subject}"[:200])
    except Exception:
        logger.warning("Could not read the mailbox", exc_info=True)
    finally:
        try:
            client.logout()
        except Exception:
            pass
    return lines


def live_context(text: str, system: str = "") -> str:
    """Fresh facts relevant to *text*, or '' when nothing needs looking up."""
    parts: List[str] = []
    here = location()

    if _WEATHER.search(text):
        match = _CITY_IN_TEXT.search(text) or _CITY_IN_PROMPT.search(system)
        city = match.group(1).strip(" .,?") if match else here.get("city", "")
        if city:
            report = _weather(city)
            if report:
                parts.append("Weather right now:\n" + report)

    if _NEWS.search(text):
        topic = ""
        about = re.search(r"\bnews (?:about|on|regarding) ([\w .'-]{2,60})", text, re.I)
        if about:
            topic = about.group(1).strip(" .,?")
        titles = _headlines(topic)
        if titles:
            where = here.get("country") or "your country"
            parts.append(
                f"Top headlines in {where} right now (translate to English if "
                "needed):\n" + "\n".join(f"- {t}" for t in titles)
            )

    if _MAIL.search(text):
        mails = unread_today()
        parts.append(
            "Unread emails received today:\n" + "\n".join(f"- {m}" for m in mails)
            if mails
            else "Unread emails received today: none."
        )

    if not parts and _LOOKUP.search(text) and len(text) < 300:
        found = _web(text)
        if found:
            parts.append("Web search results:\n" + "\n".join(f"- {r}" for r in found))

    if not parts:
        return ""
    place = ", ".join(p for p in (here.get("city"), here.get("country")) if p)
    note = f" The user is in {place}." if place else ""
    return (
        "\n\n[Live information Jarvis just fetched for this question. Use it "
        "to answer naturally; do not read it out as a list or mention this "
        f"note.{note}]\n" + "\n\n".join(parts)
    )


__all__ = ["live_context", "location", "unread_today"]
