"""Local Qwen 3.8-27B (mradermacher GGUF via LM Studio) backend for Comfy Studio.

Supports both multimodal image interrogation (via mmproj) and text-only prompt
expansion / modification through LM Studio's OpenAI-compatible API, with automatic
VRAM handoff (unloads ComfyUI models before loading the 27B model, and unloads the
27B model after inference so ComfyUI renders have full GPU headroom).
Zero extra Python dependencies (stdlib + Pillow from ComfyUI).
"""
import base64
import io
import json
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover - ComfyUI always has Pillow
    Image = None
    ImageOps = None

DEFAULT_ENDPOINT = "http://127.0.0.1:1234"
DEFAULT_MODEL = "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic"
LMS_CANDIDATES = [
    shutil.which("lms"),
    str(Path.home() / ".lmstudio" / "bin" / "lms.exe"),
    str(Path.home() / ".lmstudio" / "bin" / "lms"),
]

_LOCK = threading.Lock()


def _find_lms() -> str | None:
    for c in LMS_CANDIDATES:
        if c and os.path.isfile(c):
            return c
    return None


def _is_loopback(endpoint: str) -> bool:
    return bool(re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?(/|$)", endpoint.strip(), re.I))


def _http_json(url: str, payload: dict | None = None, timeout: int = 10):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _list_loaded_models(endpoint: str) -> list[str] | None:
    # LM Studio's /v1/models lists every DOWNLOADED model (JIT); /api/v0 says which are really loaded
    try:
        data = _http_json(endpoint.rstrip("/") + "/api/v0/models", timeout=3)
        return [m.get("id", "") for m in data.get("data", []) if isinstance(m, dict) and m.get("state") == "loaded"]
    except Exception:
        pass
    try:  # other OpenAI-compatible servers
        data = _http_json(endpoint.rstrip("/") + "/v1/models", timeout=3)
        return [m.get("id", "") for m in data.get("data", []) if isinstance(m, dict)]
    except Exception:
        return None


def _match_model(ids: list[str], *names: str) -> str | None:
    """Exact id first, then substring; never a vision projector (JoyCaption's *-mmproj contains the model name)."""
    ids = [i for i in ids if i and "mmproj" not in i.lower()]
    wanted = [n.lower() for n in names if n]
    for n in wanted:
        for i in ids:
            if i.lower() == n:
                return i
    for n in wanted:
        for i in ids:
            if n in i.lower() or i.lower() in n:
                return i
    return None


def _detect_lms_endpoint(lms: str | None) -> str | None:
    if not lms:
        return None
    try:
        res = subprocess.run([lms, "status"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
        text = (res.stdout or "") + "\n" + (res.stderr or "")
        m = re.search(r"Server:\s*ON\s*\(port:\s*(\d+)\)", text, re.I)
        if m:
            return f"http://127.0.0.1:{m.group(1)}"
    except Exception:
        pass
    return None


def _resolve_model_from_items(items: list, model: str) -> str:
    """Resolve `model` against parsed `lms ls --json` entries, matching modelKey first, then publisher/path metadata."""
    llm_items = [it for it in items if isinstance(it, dict) and it.get("modelKey") and "mmproj" not in str(it.get("modelKey")).lower()]
    wanted = model.lower()
    # 1. Exact modelKey match
    for it in llm_items:
        key = str(it["modelKey"])
        if key.lower() == wanted:
            return key
    # 2. Forward substring match on modelKey (e.g. "huihui-qwen4-35b-a3b-abliterated@q2_k_xl")
    forward = [it for it in llm_items if wanted in str(it["modelKey"]).lower()]
    if forward:
        forward.sort(key=lambda it: (not bool(it.get("vision")), len(str(it["modelKey"]))))
        return str(forward[0]["modelKey"])
    # 3. Match against publisher / path / indexedModelIdentifier / displayName (e.g. huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF/...)
    tokens = [t for t in re.split(r"[^a-z0-9]+", wanted) if t]
    meta_hits = []
    for it in llm_items:
        hay = " ".join(
            str(it.get(k) or "")
            for k in ("modelKey", "publisher", "path", "indexedModelIdentifier", "displayName")
        ).lower()
        if wanted in hay or (tokens and all(t in hay for t in tokens)):
            meta_hits.append(it)
    if meta_hits:
        meta_hits.sort(key=lambda it: (not bool(it.get("vision")), len(str(it["modelKey"]))))
        return str(meta_hits[0]["modelKey"])
    return model


def _resolve_lms_model_key(lms: str | None, model: str) -> str:
    """Resolve a model name or substring to its exact LM Studio modelKey via `lms ls --json`."""
    if not lms:
        return model
    try:
        res = subprocess.run([lms, "ls", "--json"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
        items = json.loads(res.stdout or "[]")
        if not isinstance(items, list):
            return model
        return _resolve_model_from_items(items, model)
    except Exception:
        pass
    return model


def _free_comfy_vram() -> None:
    try:
        import comfy.model_management as mm
        mm.unload_all_models()
        mm.soft_empty_cache()
    except Exception:
        pass


def _encode_pil_image(original, max_side: int = 1280) -> str:
    frame = ImageOps.exif_transpose(original) if ImageOps is not None else original
    frame = frame.copy()
    frame.thumbnail((max_side, max_side))
    if "A" in frame.getbands() or "transparency" in frame.info:
        rgba = frame.convert("RGBA")
        bg = Image.new("RGB", rgba.size, "white")
        bg.paste(rgba, mask=rgba.getchannel("A"))
        frame = bg
    else:
        frame = frame.convert("RGB")
    buf = io.BytesIO()
    frame.save(buf, format="JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _encode_image_path(path: Path, max_side: int = 1280) -> str:
    if Image is not None:
        with Image.open(path) as original:
            return _encode_pil_image(original, max_side=max_side)
    mime = mimetypes.guess_type(str(path))[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def _strip_thinking(text: str) -> str:
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
    cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\n?", "", cleaned)
    cleaned = re.sub(r"\n?```$", "", cleaned).strip()
    return cleaned


def get_status(endpoint: str = DEFAULT_ENDPOINT, model: str = DEFAULT_MODEL) -> dict:
    lms = _find_lms()
    loaded = _list_loaded_models(endpoint)
    if loaded is None and _is_loopback(endpoint):
        detected = _detect_lms_endpoint(lms)
        if detected and detected != endpoint:
            endpoint = detected
            loaded = _list_loaded_models(endpoint)
    return {
        "available": bool(lms or loaded is not None),
        "endpoint": endpoint,
        "model": model,
        "serverReachable": loaded is not None,
        "modelLoaded": bool(loaded and _match_model(loaded, model)),
        "lmsInstalled": bool(lms),
    }


def chat_completion(
    *,
    prompt: str,
    system: str = "",
    image_path: Path | None = None,
    pil_image=None,
    max_tokens: int = 1024,
    temperature: float = 0.7,
    top_p: float = 0.9,
    top_k: int = 40,
    endpoint: str = DEFAULT_ENDPOINT,
    model: str = DEFAULT_MODEL,
    auto_unload: bool = True,
) -> dict:
    """Run a chat completion (text-only or with one image) on Qwen 3.8-27B / JoyCaption via LM Studio."""
    started = time.perf_counter()
    endpoint = (endpoint or DEFAULT_ENDPOINT).strip().rstrip("/")
    model = (model or DEFAULT_MODEL).strip()

    user_content: str | list[dict]
    if pil_image is not None:
        user_content = [
            {"type": "image_url", "image_url": {"url": _encode_pil_image(pil_image, 1280)}},
            {"type": "text", "text": prompt},
        ]
    elif image_path is not None:
        user_content = [
            {"type": "image_url", "image_url": {"url": _encode_image_path(image_path, 1280)}},
            {"type": "text", "text": prompt},
        ]
    else:
        user_content = prompt

    messages: list[dict] = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": user_content})

    with _LOCK:
        lms = _find_lms()
        loaded = _list_loaded_models(endpoint)

        if loaded is None and lms and _is_loopback(endpoint):
            detected = _detect_lms_endpoint(lms)
            if detected:
                endpoint = detected
                loaded = _list_loaded_models(endpoint)

        if _is_loopback(endpoint):
            _free_comfy_vram()

        if loaded is None and lms and _is_loopback(endpoint):
            subprocess.run([lms, "server", "start"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
            for _ in range(10):
                time.sleep(0.5)
                detected = _detect_lms_endpoint(lms)
                if detected:
                    endpoint = detected
                loaded = _list_loaded_models(endpoint)
                if loaded is not None:
                    break

        if loaded is None:
            raise RuntimeError(
                f"Cannot reach LM Studio at {endpoint}. Start the LM Studio server or check that `lms` is installed."
            )

        load_key = _resolve_lms_model_key(lms, model)
        matched_model = _match_model(loaded, load_key, model)
        if not matched_model and lms and _is_loopback(endpoint):
            ctx = "8192" if "joycaption" in load_key.lower() else "16384"
            # Qwen4 35B-A3B (e.g. Huihui abliterated Q2_K_XL): let LM Studio pick GPU offload cleanly
            gpu = [] if "qwen4" in load_key.lower() else ["--gpu", "max"]
            res = subprocess.run(
                [lms, "load", load_key, *gpu, "--context-length", ctx, "--yes"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=180,
            )
            if res.returncode != 0:
                raise RuntimeError(f"lms load failed: {(res.stderr or res.stdout).strip()[-300:]}")
            loaded = _list_loaded_models(endpoint) or []
            matched_model = _match_model(loaded, load_key, model) or load_key

        target_model = matched_model or model
        if "heretic" in target_model.lower():
            # the Ref2VA rewriter reasons (~4k tokens) even with thinking off; a 512-768 budget ends with empty content
            max_tokens = max(int(max_tokens), 8192)
        payload = {
            "model": target_model,
            "messages": messages,
            "temperature": float(temperature),
            "top_p": float(top_p),
            "top_k": int(top_k),
            "max_tokens": int(max_tokens),
        }
        if "qwen4" in target_model.lower():
            # LM Studio ignores enable_thinking for Qwen4; its template reads reasoning_effort instead
            payload["reasoning_effort"] = "none"
        elif "qwen" in target_model.lower():
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        try:
            data = _http_json(endpoint + "/v1/chat/completions", payload=payload, timeout=600)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")[:400]
            raise RuntimeError(f"LM Studio HTTP {e.code}: {body}") from e
        except Exception as e:
            raise RuntimeError(f"LM Studio request failed: {e}") from e
        finally:
            if auto_unload and lms and _is_loopback(endpoint):
                try:
                    subprocess.run([lms, "unload", target_model], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
                except Exception:
                    pass

    choice = (data.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    raw_content = (msg.get("content") or "").strip()
    cleaned = _strip_thinking(raw_content)
    if not cleaned:
        raise RuntimeError(f"{target_model} returned no text.")

    return {
        "text": cleaned,
        "model": target_model,
        "ms": int((time.perf_counter() - started) * 1000),
    }
