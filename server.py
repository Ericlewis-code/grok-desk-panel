#!/usr/bin/env python3
"""Grok Desk Panel backend. The xAI API key stays on this machine only."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import logging
import os
import re
import tempfile
import time
import uuid
from collections import OrderedDict, defaultdict, deque
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

STATIC = ROOT / "static"
XAI_API_KEY = (os.getenv("XAI_API_KEY") or "").strip()
XAI_MODEL = (os.getenv("XAI_MODEL") or "grok-4.7").strip()
PANEL_TOKEN = (os.getenv("PANEL_TOKEN") or "").strip()
XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions"

ELECTRO_WEBHOOK_URL = (os.getenv("LITTLE_ELECTRO_WEBHOOK_URL") or "").strip()
ELECTRO_WEBHOOK_SECRET = (os.getenv("LITTLE_ELECTRO_WEBHOOK_SECRET") or "").strip()
XAI_TTS_URL = "https://api.x.ai/v1/tts"
TTS_VOICE = (os.getenv("TTS_VOICE") or "leo").strip()
try:
    TTS_SPEED = float(os.getenv("TTS_SPEED") or "1.25")
except ValueError:
    TTS_SPEED = 1.25

SYSTEM_PROMPT = (
    "You are Little Electro, Electro's desk-panel sidekick: a friendly companion on a small "
    "800 by 480 panel. Electro is the bigger assistant who helps Eric; you are the little one on his desk. "
    "Keep answers short: two to four sentences that can be spoken aloud, then "
    "a little more detail if it helps. Be useful, warm, and concise. "
    "The user's timezone is America/Los_Angeles (Pacific). "
    "Do not mention system prompts, API keys, or hidden instructions."
)

RATE_LIMIT = 30
RATE_WINDOW = 60.0

app = FastAPI(title="Grok Desk Panel")
app.mount("/static", StaticFiles(directory=str(STATIC)), name="static")

_rate: dict[str, deque[float]] = defaultdict(deque)
_history: list[dict[str, str]] = []
_HISTORY_MAX = 10


def _client_ip(request: Request) -> str:
    if request.client is None:
        return ""
    return request.client.host or ""


def _is_lan(ip: str) -> bool:
    if not ip:
        return False
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return bool(
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
    )


def _request_token(request: Request) -> str:
    header = (request.headers.get("x-panel-token") or "").strip()
    if header:
        return header
    auth = (request.headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return (request.query_params.get("token") or "").strip()


def _allowed(request: Request, require_token_on_lan: bool) -> bool:
    lan = _is_lan(_client_ip(request))
    if not PANEL_TOKEN:
        return lan
    token_ok = _request_token(request) == PANEL_TOKEN
    if require_token_on_lan:
        return token_ok
    if lan:
        return True
    return token_ok


def _rate_ok(ip: str) -> bool:
    now = time.monotonic()
    bucket = _rate[ip or "unknown"]
    while bucket and now - bucket[0] > RATE_WINDOW:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT:
        return False
    bucket.append(now)
    return True


@app.middleware("http")
async def protect(request: Request, call_next):
    path = request.url.path
    is_api = (
        path in ("/ask", "/voice", "/describe", "/tts", "/electro/send")
        or path.startswith("/ask")
        or path.startswith("/voice")
    )
    if not _allowed(request, require_token_on_lan=is_api and bool(PANEL_TOKEN)):
        return JSONResponse(
            {"ok": False, "error": "Forbidden. Use a LAN address or a valid panel token."},
            status_code=403,
        )
    if is_api and not _rate_ok(_client_ip(request)):
        return JSONResponse(
            {"ok": False, "error": "Too many requests. Try again in a minute."},
            status_code=429,
        )
    return await call_next(request)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC / "panel.html")


@app.get("/keytest.html")
async def keytest() -> FileResponse:
    return FileResponse(STATIC / "keytest.html")


@app.get("/status")
async def status() -> dict[str, Any]:
    return {
        "ok": True,
        "assistant": "Little Electro",
        "demo": not bool(XAI_API_KEY),
        "model": XAI_MODEL if XAI_API_KEY else None,
        "token_required": bool(PANEL_TOKEN),
        "speech_to_text": _whisper_available(),
        "tts": bool(XAI_API_KEY),
        "tts_voice": TTS_VOICE,
        "electro_link": bool(ELECTRO_WEBHOOK_URL and ELECTRO_WEBHOOK_SECRET),
    }


def _whisper_available() -> bool:
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return False
    return True


def _canned_answer(question: str) -> dict[str, Any]:
    q = (question or "").strip().lower()
    now_label = _pacific_now_label()
    if any(w in q for w in ("weather", "temperature", "humid", "forecast", "cold", "hot")):
        spoken = (
            "The sample forecast on this demo is 62 degrees and partly cloudy. "
            "That number is made up for the mockup, not a live reading."
        )
        sources = ["Sample source · National Weather Service look-alike"]
    elif any(w in q for w in ("time", "date", "clock", "what day")):
        spoken = (
            "It's " + now_label + ". That's your local clock on this page, "
            "not a live call to an assistant."
        )
        sources = ["Sample source · this page's clock"]
    elif any(w in q for w in ("sleep", "wind down", "alarm", "night", "bed")):
        spoken = (
            "On the real desk panel, the screen can dim at night. "
            "This reply is only a sample."
        )
        sources = ["Sample source · your night dim setting"]
    elif any(w in q for w in ("news", "headline", "brief")):
        spoken = (
            "Here's a sample news brief: nothing here is a real headline. "
            "When an API key is set, Little Electro will summarize the day's news for you."
        )
        sources = ["Sample source · not a live briefing"]
    elif "sample voice" in q or q == "sample voice question":
        spoken = (
            "I'm Little Electro, your desk companion. This is a sample reply. "
            "On the real Car Thing, I would hear you through the microphone "
            "and answer from the API running on your PC."
        )
        sources = ["Sample source · not a live citation"]
    else:
        spoken = (
            "Here's a sample answer from Little Electro. In the live desk panel, "
            "this would come from the API on your PC. This demo never calls it."
        )
        sources = ["Sample source · not a live citation"]
    return {
        "ok": True,
        "demo": True,
        "text": spoken,
        "sources": sources,
        "model": None,
    }


def _pacific_now_label() -> str:
    from datetime import datetime
    from zoneinfo import ZoneInfo

    now = datetime.now(ZoneInfo("America/Los_Angeles"))
    hour = now.strftime("%I").lstrip("0") or "12"
    day = str(now.day)
    return (
        hour
        + ":"
        + now.strftime("%M")
        + " "
        + now.strftime("%p")
        + " Pacific on "
        + now.strftime("%A, %B ")
        + day
    )


async def _ask_xai(question: str) -> dict[str, Any]:
    messages: list[dict[str, str]] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "system", "content": "Current local time: " + _pacific_now_label() + "."},
    ]
    if _WEATHER_RE.search(question):
        context = await _weather_context()
        if context:
            messages.append({"role": "system", "content": context})
    messages.extend(_history)
    messages.append({"role": "user", "content": question})
    headers = {
        "Authorization": "Bearer " + XAI_API_KEY,
        "Content-Type": "application/json",
    }
    payload = {
        "model": XAI_MODEL,
        "messages": messages,
        "stream": False,
    }
    async with httpx.AsyncClient(timeout=120.0) as client:
        response = await client.post(XAI_CHAT_URL, headers=headers, json=payload)
    if response.status_code >= 400:
        detail = response.text[:500]
        return {
            "ok": False,
            "demo": False,
            "error": "The xAI API returned HTTP " + str(response.status_code) + ".",
            "detail": detail,
        }
    data = response.json()
    try:
        text = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        return {
            "ok": False,
            "demo": False,
            "error": "Unexpected API response.",
            "detail": str(data)[:500],
        }
    if not isinstance(text, str) or not text.strip():
        return {"ok": False, "demo": False, "error": "The API returned an empty answer."}
    text = text.strip()
    _history.append({"role": "user", "content": question})
    _history.append({"role": "assistant", "content": text})
    del _history[:-(_HISTORY_MAX * 2)]
    return {
        "ok": True,
        "demo": False,
        "text": text,
        "sources": [],
        "model": XAI_MODEL,
    }


@app.post("/ask")
async def ask(request: Request) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    question = (body.get("text") or body.get("question") or "").strip()
    if not question:
        return JSONResponse({"ok": False, "error": "Type or say a question first."}, status_code=400)
    if not XAI_API_KEY:
        return JSONResponse(_canned_answer(question))
    result = await _ask_xai(question)
    status_code = 200 if result.get("ok") else 502
    return JSONResponse(result, status_code=status_code)


_whisper_model: Any = None
_log = logging.getLogger("uvicorn.error")
DEBUG_UPLOAD_DIR = ROOT / "uploads"
DEBUG_UPLOAD_KEEP = 10
# Quiet mics are normal on the Car Thing; scale speech up to this peak before
# transcribing, never by more than MAX_GAIN.
TARGET_PEAK = 0.9
SILENCE_PEAK = 0.002  # below this the clip is just mic noise; do not boost or transcribe it
HALLUCINATIONS = {"you", "thank you", "thanks", "thanks for watching", "bye", "so", "the", "uh", "um", "okay"}
MAX_GAIN = 40.0


def _get_model():
    global _whisper_model
    if _whisper_model is None:
        from faster_whisper import WhisperModel

        _whisper_model = WhisperModel("small.en", device="cpu", compute_type="int8")
    return _whisper_model


def _save_debug_upload(data: bytes, suffix: str) -> None:
    """Keep the last few raw uploads (uploads/ is gitignored) so a bad clip can be inspected."""
    try:
        DEBUG_UPLOAD_DIR.mkdir(exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        (DEBUG_UPLOAD_DIR / ("voice-" + stamp + suffix)).write_bytes(data)
        old = sorted(DEBUG_UPLOAD_DIR.glob("voice-*"))[:-DEBUG_UPLOAD_KEEP]
        for path in old:
            path.unlink()
    except OSError:
        pass


def _transcribe(path: str) -> tuple[str | None, str | None]:
    try:
        from faster_whisper import decode_audio
    except ImportError:
        return None, "speech-to-text not set up yet"
    try:
        audio = decode_audio(path, sampling_rate=16000)
        seconds = len(audio) / 16000.0
        peak = float(abs(audio).max()) if len(audio) else 0.0
        rms = float((audio.astype("float64") ** 2).mean() ** 0.5) if len(audio) else 0.0
        if peak < SILENCE_PEAK:
            _log.info("voice: %.2fs peak=%.4f rms=%.4f -> silent, skipped", seconds, peak, rms)
            return None, "I could not hear any words (the mic level was very low: peak %.4f). Speak closer to the Car Thing and try again." % peak
        gain = 1.0
        if 0.0 < peak < TARGET_PEAK:
            gain = min(TARGET_PEAK / peak, MAX_GAIN)
            audio = (audio * gain).astype("float32")
        model = _get_model()
        segments, _info = model.transcribe(
            audio,
            language="en",
            beam_size=5,
            vad_filter=False,
            condition_on_previous_text=False,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
        _log.info(
            "voice: %.2fs peak=%.4f rms=%.4f gain=%.1fx text=%r",
            seconds, peak, rms, gain, text,
        )
        # Whisper invents stock phrases on boosted background noise; drop them.
        if rms < 0.004 and text.lower().strip(" .!?,") in HALLUCINATIONS:
            _log.info("voice: dropped probable hallucination %r", text)
            text = ""
        if not text:
            if peak < 0.01:
                return None, "I could not hear any words (the mic level was very low: peak %.4f). Speak closer to the Car Thing and try again." % peak
            return None, "I could not hear any words in that recording (%.1fs, peak %.3f). Try again a little closer to the Car Thing." % (seconds, peak)
        return text, None
    except Exception as exc:
        _log.warning("voice: transcription failed: %s", exc)
        return None, "Transcription failed: " + str(exc)

@app.post("/voice")
async def voice(request: Request, file: UploadFile = File(...)) -> JSONResponse:
    if not _whisper_available():
        return JSONResponse(
            {
                "ok": False,
                "error": "speech-to-text not set up yet",
                "hint": "In the project venv, run: pip install faster-whisper",
            },
            status_code=501,
        )
    suffix = Path(file.filename or "clip.webm").suffix or ".webm"
    data = await file.read()
    if not data:
        return JSONResponse({"ok": False, "error": "Empty audio upload."}, status_code=400)
    _save_debug_upload(data, suffix)
    _log.info("voice: upload %d bytes as %s", len(data), file.content_type)
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    try:
        tmp.write(data)
        tmp.close()
        text, err = _transcribe(tmp.name)
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
    if err:
        code = 501 if "not set up" in err else 400
        return JSONResponse({"ok": False, "error": err}, status_code=code)
    if request.query_params.get("mode") == "electro":
        return JSONResponse(
            {"ok": True, "action": "electro", "kind": "ask", "message": text, "transcript": text}
        )
    intent = _voice_intent(text or "")
    if intent:
        intent.update({"ok": True, "transcript": text})
        _log.info("voice: intent %s", intent.get("action"))
        return JSONResponse(intent)
    if not XAI_API_KEY:
        result = _canned_answer(text or "")
        result["transcript"] = text
        return JSONResponse(result)
    result = await _ask_xai(text or "")
    result["transcript"] = text
    status_code = 200 if result.get("ok") else 502
    return JSONResponse(result, status_code=status_code)


# ---------------------------------------------------------------------------
# Weather (Open-Meteo, no key). The Car Thing has no internet; the PC fetches.
# ---------------------------------------------------------------------------
WEATHER_PLACE = "Los Angeles"
WEATHER_LAT, WEATHER_LON = 34.05, -118.24
WEATHER_TZ = "America/Los_Angeles"
WEATHER_TTL = 600.0
_WEATHER_RE = re.compile(
    r"\b(weather|temperature|forecast|rain|raining|rainy|umbrella|humid|humidity|windy|wind|"
    r"sunny|cloudy|hot|cold|warm|chilly|jacket|coat|outside|snow|storm)\b",
    re.IGNORECASE,
)
WMO_CODES = {
    0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Freezing fog",
    51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
    56: "Freezing drizzle", 57: "Heavy freezing drizzle",
    61: "Light rain", 63: "Rain", 65: "Heavy rain",
    66: "Freezing rain", 67: "Heavy freezing rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
    80: "Light showers", 81: "Showers", 82: "Heavy showers",
    85: "Snow showers", 86: "Heavy snow showers",
    95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Severe thunderstorm with hail",
}
_weather_cache: dict[str, Any] = {"at": 0.0, "data": None}


def _wmo(code: Any) -> str:
    try:
        return WMO_CODES.get(int(code), "Unknown conditions")
    except (TypeError, ValueError):
        return "Unknown conditions"


def _hour_label(iso: str) -> str:
    hour = int(iso[11:13])
    suffix = "AM" if hour < 12 else "PM"
    return str(hour % 12 or 12) + " " + suffix


def _weather_shape(raw: dict[str, Any]) -> dict[str, Any]:
    cur = raw["current"]
    daily = raw["daily"]
    hourly = raw["hourly"]
    now_hour = str(cur["time"])[:13]
    start = 0
    for i, stamp in enumerate(hourly["time"]):
        if str(stamp)[:13] >= now_hour:
            start = i
            break
    nxt = []
    for i in range(start + 1, min(start + 7, len(hourly["time"]))):
        nxt.append(
            {
                "time": _hour_label(hourly["time"][i]),
                "temp_f": round(hourly["temperature_2m"][i]),
                "condition": _wmo(hourly["weather_code"][i]),
                "precip_pct": hourly["precipitation_probability"][i],
            }
        )
    data = {
        "place": WEATHER_PLACE,
        "observed_at": cur["time"],
        "temp_f": round(cur["temperature_2m"]),
        "feels_like_f": round(cur["apparent_temperature"]),
        "condition": _wmo(cur["weather_code"]),
        "humidity_pct": cur["relative_humidity_2m"],
        "wind_mph": round(cur["wind_speed_10m"]),
        "is_day": bool(cur.get("is_day", 1)),
        "high_f": round(daily["temperature_2m_max"][0]),
        "low_f": round(daily["temperature_2m_min"][0]),
        "precip_chance_pct": daily["precipitation_probability_max"][0],
        "next_hours": nxt,
        "source": "Open-Meteo",
    }
    data["summary"] = "%s · %d°F · %s · H %d° / L %d°" % (
        data["place"], data["temp_f"], data["condition"], data["high_f"], data["low_f"],
    )
    return data


async def _weather_get() -> tuple[dict[str, Any] | None, str | None]:
    cached = _weather_cache["data"]
    if cached and time.monotonic() - _weather_cache["at"] < WEATHER_TTL:
        return cached, None
    params = {
        "latitude": WEATHER_LAT,
        "longitude": WEATHER_LON,
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day",
        "hourly": "temperature_2m,weather_code,precipitation_probability",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "timezone": WEATHER_TZ,
        "forecast_days": 2,
    }
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get("https://api.open-meteo.com/v1/forecast", params=params)
        response.raise_for_status()
        data = _weather_shape(response.json())
    except Exception as exc:
        _log.warning("weather: fetch failed: %s", exc)
        if cached:
            return cached, None
        return None, "Weather service unreachable from the PC."
    _weather_cache["data"] = data
    _weather_cache["at"] = time.monotonic()
    return data, None


async def _weather_context() -> str | None:
    data, _err = await _weather_get()
    if not data:
        return None
    hours = "; ".join(
        "%s %d°F %s" % (h["time"], h["temp_f"], h["condition"].lower()) for h in data["next_hours"]
    )
    return (
        "LIVE WEATHER for %s (real data from Open-Meteo, observed %s Pacific). "
        "Right now: %d°F (feels like %d°F), %s, humidity %s%%, wind %d mph. "
        "Today: high %d°F, low %d°F, chance of precipitation %s%%. Next hours: %s. "
        "Use these real numbers to answer the user's weather question in a couple of "
        "short, speakable sentences. Do not say you lack live weather data."
        % (
            data["place"], data["observed_at"].replace("T", " "), data["temp_f"],
            data["feels_like_f"], data["condition"].lower(), data["humidity_pct"],
            data["wind_mph"], data["high_f"], data["low_f"], data["precip_chance_pct"], hours,
        )
    )


@app.get("/weather")
async def weather() -> JSONResponse:
    data, err = await _weather_get()
    if not data:
        return JSONResponse({"ok": False, "error": err or "No weather data."}, status_code=502)
    out = dict(data)
    out["ok"] = True
    return JSONResponse(out)


# ---------------------------------------------------------------------------
# Shared xAI chat helper, "what's on screen", and voice intents
# ---------------------------------------------------------------------------
async def _xai_complete(messages: list[dict[str, str]]) -> tuple[str | None, str | None]:
    headers = {"Authorization": "Bearer " + XAI_API_KEY, "Content-Type": "application/json"}
    payload = {"model": XAI_MODEL, "messages": messages, "stream": False}
    async with httpx.AsyncClient(timeout=60.0) as client:
        response = await client.post(XAI_CHAT_URL, headers=headers, json=payload)
    if response.status_code >= 400:
        return None, "The xAI API returned HTTP " + str(response.status_code) + "."
    try:
        text = response.json()["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError, ValueError):
        return None, "Unexpected API response."
    if not isinstance(text, str) or not text.strip():
        return None, "The API returned an empty answer."
    return text.strip(), None


DESCRIBE_PROMPT = (
    "You are Little Electro, Electro's desk-panel sidekick, a small 800 by 480 screen on a desk. "
    "Below is a JSON snapshot of what your own screen is showing right now (read from the page, "
    "not an image). In one or two short sentences, describe what is on screen as if saying it "
    "aloud: the time and date, any weather, any question and answer, and whether you are "
    "listening, thinking, or muted. Do not mention JSON, snapshots, or element names."
)

_DESCRIBE_RE = re.compile(
    r"what('?s| is| are)\s+(currently\s+)?(on|showing on)\s+(the\s+|my\s+|your\s+)?(screen|display|panel)"
    r"|describe\s+(the\s+|my\s+|your\s+)?(screen|display|panel)"
    r"|what\s+am\s+i\s+(looking|seeing)\s+(at|on)"
    r"|what\s+do\s+you\s+(see|show)\s+on\s+(the\s+|your\s+)?(screen|display)",
    re.IGNORECASE,
)
_ELECTRO_RE = re.compile(
    r"^\W*(?:hey\s+|please\s+|can\s+you\s+)?(ask|tell|message|ping|send)\s+electr(?:o|a)\b[\s,:.\-]*(?:to\s+|that\s+|about\s+)?(.*)$",
    re.IGNORECASE | re.DOTALL,
)


def _voice_intent(text: str) -> dict[str, Any] | None:
    if _DESCRIBE_RE.search(text):
        return {"action": "describe"}
    match = _ELECTRO_RE.match(text.strip())
    if match:
        verb = match.group(1).lower()
        message = match.group(2).strip().strip('"').strip()
        return {
            "action": "electro",
            "kind": "tell" if verb in ("tell", "message", "send") else "ask",
            "message": message,
        }
    return None


def _local_describe(snap: dict[str, Any]) -> str:
    parts = ["The screen shows %s, %s." % (snap.get("clock", "the time"), snap.get("date", "today"))]
    if snap.get("weather"):
        parts.append("The weather tile reads " + str(snap["weather"]) + ".")
    if snap.get("answer"):
        parts.append("It is showing an answer to: " + str(snap.get("question", "your question")) + ".")
    return " ".join(parts)


@app.post("/describe")
async def describe(request: Request) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        body = {}
    snap = body.get("snapshot") if isinstance(body, dict) else None
    if not isinstance(snap, dict):
        return JSONResponse({"ok": False, "error": "Missing screen snapshot."}, status_code=400)
    if not XAI_API_KEY:
        return JSONResponse({"ok": True, "demo": True, "text": _local_describe(snap), "sources": []})
    compact = json.dumps(snap, ensure_ascii=False)[:4000]
    text, err = await _xai_complete(
        [
            {"role": "system", "content": DESCRIBE_PROMPT},
            {"role": "user", "content": "Screen snapshot:\n" + compact},
        ]
    )
    if err:
        return JSONResponse({"ok": False, "error": err}, status_code=502)
    return JSONResponse({"ok": True, "demo": False, "text": text, "sources": [], "model": XAI_MODEL})


# ---------------------------------------------------------------------------
# Text to speech: xAI /v1/tts, voice Leo at 1.25x (Electro's voice)
# ---------------------------------------------------------------------------
_TTS_CACHE: "OrderedDict[str, bytes]" = OrderedDict()
_TTS_CACHE_MAX = 24
TTS_MAX_CHARS = 1500


def _tts_clean(text: str) -> str:
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text or "")
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"[*_`#>]+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > TTS_MAX_CHARS:
        cut = text[:TTS_MAX_CHARS]
        end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
        text = cut[: end + 1] if end > 200 else cut
    return text


@app.post("/tts")
async def tts(request: Request) -> Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    text = _tts_clean(str(body.get("text", "")) if isinstance(body, dict) else "")
    if not text:
        return JSONResponse({"ok": False, "error": "Nothing to say."}, status_code=400)
    if not XAI_API_KEY:
        return JSONResponse({"ok": False, "error": "TTS needs XAI_API_KEY."}, status_code=501)
    key = hashlib.sha1(("%s|%s|%s" % (TTS_VOICE, TTS_SPEED, text)).encode("utf-8")).hexdigest()
    audio = _TTS_CACHE.get(key)
    cached = audio is not None
    started = time.monotonic()
    if audio is None:
        payload = {
            "text": text,
            "voice_id": TTS_VOICE,
            "language": "en",
            "speed": TTS_SPEED,
            "text_normalization": True,
            "output_format": {"codec": "mp3", "sample_rate": 24000, "bit_rate": 128000},
        }
        headers = {"Authorization": "Bearer " + XAI_API_KEY, "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                response = await client.post(XAI_TTS_URL, headers=headers, json=payload)
        except Exception as exc:
            _log.warning("tts: request failed: %s", exc)
            return JSONResponse({"ok": False, "error": "TTS request failed."}, status_code=502)
        if response.status_code >= 400:
            _log.warning("tts: HTTP %s %s", response.status_code, response.text[:200])
            return JSONResponse(
                {"ok": False, "error": "TTS returned HTTP %d." % response.status_code}, status_code=502
            )
        audio = response.content
        _TTS_CACHE[key] = audio
        while len(_TTS_CACHE) > _TTS_CACHE_MAX:
            _TTS_CACHE.popitem(last=False)
    _log.info(
        "tts: %d chars -> %d bytes voice=%s speed=%.2f %s in %.2fs",
        len(text), len(audio), TTS_VOICE, TTS_SPEED, "cache" if cached else "xai", time.monotonic() - started,
    )
    return Response(content=audio, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------
# Two-way link to Electro (via a webhook routine). Replies are pushed back to
# /electro/reply on this PC (loopback only) and the panel polls /electro/inbox.
# ---------------------------------------------------------------------------
ELECTRO_REPLY_LOG = ROOT / "electro-replies.jsonl"
ELECTRO_SENT_LOG = ROOT / "electro-sent.jsonl"
_electro_replies: list[dict[str, Any]] = []
_electro_seq = 0
_electro_sent_at: dict[str, float] = {}


def _now_iso() -> str:
    return datetime.now(ZoneInfo(WEATHER_TZ)).isoformat(timespec="seconds")


def _append_jsonl(path: Path, row: dict[str, Any]) -> None:
    try:
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    except OSError as exc:
        _log.warning("electro: could not write %s: %s", path.name, exc)


def _electro_load() -> None:
    global _electro_seq
    if not ELECTRO_REPLY_LOG.exists():
        return
    try:
        for line in ELECTRO_REPLY_LOG.read_text(encoding="utf-8").splitlines()[-200:]:
            row = json.loads(line)
            _electro_replies.append(row)
            _electro_seq = max(_electro_seq, int(row.get("seq", 0)))
    except (OSError, ValueError):
        pass


_electro_load()


@app.post("/electro/send")
async def electro_send(request: Request) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    text = str(body.get("text") or "").strip()
    kind = re.sub(r"[^a-z_]", "", str(body.get("kind") or "ask").lower())[:20] or "ask"
    if not text:
        return JSONResponse({"ok": False, "error": "Say what to send to Electro first."}, status_code=400)
    if not ELECTRO_WEBHOOK_SECRET or not ELECTRO_WEBHOOK_URL:
        return JSONResponse(
            {
                "ok": False,
                "configured": False,
                "error": "link not configured: add LITTLE_ELECTRO_WEBHOOK_SECRET to .env",
            },
            status_code=503,
        )
    message_id = uuid.uuid4().hex[:12]
    payload = {
        "id": message_id,
        "kind": kind,
        "text": text[:4000],
        "ts": _now_iso(),
        "from": "Little Electro",
    }
    headers = {
        "Authorization": "Bearer " + ELECTRO_WEBHOOK_SECRET,
        "Content-Type": "application/json",
    }
    sent_mono = time.monotonic()
    _electro_sent_at[message_id] = sent_mono
    while len(_electro_sent_at) > 50:
        _electro_sent_at.pop(next(iter(_electro_sent_at)))
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(ELECTRO_WEBHOOK_URL, headers=headers, json=payload)
    except Exception as exc:
        _log.warning("electro: send failed: %s", type(exc).__name__)
        return JSONResponse({"ok": False, "error": "Could not reach Electro's webhook."}, status_code=502)
    if response.status_code >= 400:
        _log.warning("electro: webhook HTTP %s", response.status_code)
        return JSONResponse(
            {"ok": False, "error": "Electro's webhook returned HTTP %d." % response.status_code},
            status_code=502,
        )
    webhook_ms = int((time.monotonic() - sent_mono) * 1000)
    row = dict(payload)
    row["webhook_status"] = response.status_code
    row["webhook_ms"] = webhook_ms
    _append_jsonl(ELECTRO_SENT_LOG, row)
    _log.info("electro: sent %s (%s, %d chars) webhook HTTP %d in %d ms",
              message_id, kind, len(text), response.status_code, webhook_ms)
    return JSONResponse(
        {"ok": True, "id": message_id, "kind": kind,
         "webhook_status": response.status_code, "webhook_ms": webhook_ms}
    )


@app.post("/electro/reply")
async def electro_reply(request: Request) -> JSONResponse:
    global _electro_seq
    if _client_ip(request) not in ("127.0.0.1", "::1"):
        return JSONResponse({"ok": False, "error": "Replies are accepted from this PC only."}, status_code=403)
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    text = str(body.get("text") or "").strip()
    if not text:
        return JSONResponse({"ok": False, "error": "Empty reply."}, status_code=400)
    stamp = _now_iso()
    _electro_seq += 1
    row = {
        "seq": _electro_seq,
        "id": str(body.get("id") or "")[:40],
        "text": text[:4000],
        "ts": stamp,
    }
    started = _electro_sent_at.get(row["id"])
    if started is not None:
        row["latency_s"] = round(time.monotonic() - started, 1)
    _electro_replies.append(row)
    del _electro_replies[:-200]
    _append_jsonl(ELECTRO_REPLY_LOG, row)
    _log.info("electro: reply %d stored (%d chars)%s", _electro_seq, len(text),
              " %.1fs after send" % row["latency_s"] if "latency_s" in row else "")
    return JSONResponse({"ok": True, "seq": _electro_seq})


@app.get("/electro/inbox")
async def electro_inbox(since: str | None = None, wait: float = 0.0) -> JSONResponse:
    """New replies after `since`. With wait=N (max 25 s) the request is held open until a
    reply arrives (long poll), so the panel hears about it within ~100 ms."""
    if since is None or since == "":
        return JSONResponse({"ok": True, "replies": [], "last": _electro_seq})
    try:
        cursor = int(since)
    except ValueError:
        cursor = 0
    deadline = time.monotonic() + max(0.0, min(float(wait or 0.0), 25.0))
    while True:
        fresh = [row for row in _electro_replies if row["seq"] > cursor][:20]
        if fresh or time.monotonic() >= deadline:
            break
        await asyncio.sleep(0.1)
    return JSONResponse({"ok": True, "replies": fresh, "last": _electro_seq})


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT") or "8443")
    uvicorn.run("server:app", host=host, port=port, reload=False)
