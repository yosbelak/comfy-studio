"""Comfy Studio: serves the studio web app from ComfyUI at /studio/ (same origin, so no CORS or proxy)."""
import asyncio
import hashlib
import importlib.util
import os
from pathlib import Path

import folder_paths
from aiohttp import web
from PIL import Image, ImageOps
from server import PromptServer

HERE = os.path.dirname(os.path.realpath(__file__))
DIST = os.path.join(HERE, "dist")
INDEX = os.path.join(DIST, "index.html")


def _load_qwen_llm():
    spec = importlib.util.spec_from_file_location("comfy_studio_qwen_llm", os.path.join(HERE, "qwen_llm.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


qwen_llm = _load_qwen_llm()

routes = PromptServer.instance.routes


@routes.get("/studio")
async def studio_redirect(request):
    raise web.HTTPFound("/studio/")


@routes.get("/studio/")
async def studio_index(request):
    if not os.path.isfile(INDEX):
        return web.Response(status=500, text="Comfy Studio: dist/ is missing. Reinstall the release zip.")
    # index.html changes with every release; the hashed assets can be cached
    return web.FileResponse(INDEX, headers={"Cache-Control": "no-cache"})


# Small cached thumbnails for the filmstrip and gallery. /view?preview=webp re-encodes the FULL image on
# every request (22-47 s for a 4-8 MP render while ComfyUI works), so thumbnails used to trickle in.
THUMB_DIR = os.path.join(folder_paths.get_user_directory(), "studio_thumbs")


def _make_thumb(src, out, size):
    os.makedirs(THUMB_DIR, exist_ok=True)
    with Image.open(src) as im:
        im.draft("RGB", (size, size))  # JPEG decodes straight at a reduced scale
        im = ImageOps.exif_transpose(im).convert("RGB")  # phone photos: upright, as LoadImage loads them
        im.thumbnail((size, size), Image.LANCZOS)
        tmp = out + ".tmp"
        im.save(tmp, "WEBP", quality=80)
        os.replace(tmp, out)


def _resolve_comfy_file(img_type: str, subfolder: str, filename: str) -> str:
    base = folder_paths.get_directory_by_type(img_type or "output")
    if base is None:
        raise web.HTTPBadRequest(text="unknown type")
    base = os.path.abspath(base)
    path = os.path.abspath(os.path.join(base, os.path.normpath(subfolder or ""), os.path.basename(filename or "")))
    # same containment rule as /view: nothing outside input/output/temp
    if os.path.commonpath([path, base]) != base or not os.path.isfile(path):
        raise web.HTTPNotFound()
    return path


@routes.get("/studio/thumb")
async def studio_thumb(request):
    q = request.rel_url.query
    path = _resolve_comfy_file(q.get("type", "output"), q.get("subfolder", ""), q.get("filename", ""))
    try:
        size = min(1024, max(64, int(q.get("size", "384"))))
    except ValueError:
        raise web.HTTPBadRequest(text="bad size")
    st = os.stat(path)
    # "2": bump when thumbnails change, with the v= in the web app's thumbUrl (browsers keep them for a year)
    out = os.path.join(THUMB_DIR, hashlib.sha1(f"2|{path}|{st.st_mtime_ns}|{size}".encode()).hexdigest() + ".webp")
    if not os.path.isfile(out):
        await asyncio.get_running_loop().run_in_executor(None, _make_thumb, path, out, size)
    # the key includes the file's mtime, so a cached thumbnail never goes stale
    return web.FileResponse(out, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@routes.get("/studio/llm/status")
async def studio_llm_status(request):
    q = request.rel_url.query
    endpoint = q.get("endpoint") or qwen_llm.DEFAULT_ENDPOINT
    model = q.get("model") or qwen_llm.DEFAULT_MODEL
    info = await asyncio.get_running_loop().run_in_executor(None, lambda: qwen_llm.get_status(endpoint=endpoint, model=model))
    return web.json_response(info)


@routes.post("/studio/llm/chat")
async def studio_llm_chat(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "JSON body must be an object"}, status=400)

    prompt = str(body.get("prompt") or "").strip()
    if not prompt:
        return web.json_response({"error": "Prompt is required"}, status=400)

    image_path: Path | None = None
    image = body.get("image")
    if isinstance(image, dict) and image.get("filename"):
        image_path = Path(
            _resolve_comfy_file(
                str(image.get("type") or "input"),
                str(image.get("subfolder") or ""),
                str(image.get("filename") or ""),
            )
        )

    kwargs = {
        "prompt": prompt,
        "system": str(body.get("system") or ""),
        "image_path": image_path,
        "max_tokens": int(body.get("max_tokens") or 1024),
        "temperature": float(body.get("temperature") if body.get("temperature") is not None else 0.7),
        "top_p": float(body.get("top_p") if body.get("top_p") is not None else 0.9),
        "top_k": int(body.get("top_k") if body.get("top_k") is not None else 40),
        "endpoint": str(body.get("endpoint") or qwen_llm.DEFAULT_ENDPOINT),
        "model": str(body.get("model") or qwen_llm.DEFAULT_MODEL),
        "auto_unload": bool(body.get("auto_unload", True)),
    }
    try:
        result = await asyncio.get_running_loop().run_in_executor(None, lambda: qwen_llm.chat_completion(**kwargs))
        return web.json_response(result)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=502)

class StudioLMStudioChat:
    """Queueable ComfyUI node that runs LM Studio vision/text models (Qwen3.8 27B / JoyCaption)
    inside ComfyUI's execution queue so VRAM handoff never collides with active renders."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompt": ("STRING", {"multiline": True}),
                "model": ("STRING", {"default": qwen_llm.DEFAULT_MODEL}),
            },
            "optional": {
                "system": ("STRING", {"multiline": True, "default": ""}),
                "image": ("IMAGE",),
                "max_tokens": ("INT", {"default": 768, "min": 16, "max": 8192}),
                "temperature": ("FLOAT", {"default": 0.7, "min": 0.0, "max": 2.0, "step": 0.05}),
                "top_p": ("FLOAT", {"default": 0.9, "min": 0.0, "max": 1.0, "step": 0.05}),
                "top_k": ("INT", {"default": 40, "min": 1, "max": 200}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFF}),
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = "Comfy Studio"

    def run(
        self,
        prompt,
        model,
        system="",
        image=None,
        max_tokens=768,
        temperature=0.7,
        top_p=0.9,
        top_k=40,
        seed=0,
    ):
        pil_image = None
        if image is not None:
            frame = image[0] if hasattr(image, "__getitem__") and getattr(image, "ndim", 0) == 4 else image
            if hasattr(frame, "detach"):
                frame = frame.detach().cpu().numpy()
            import numpy as np
            arr = np.clip(np.asarray(frame, dtype=np.float32) * 255.0, 0, 255).astype(np.uint8)
            pil_image = Image.fromarray(arr)
        result = qwen_llm.chat_completion(
            prompt=str(prompt),
            system=str(system or ""),
            pil_image=pil_image,
            max_tokens=int(max_tokens),
            temperature=float(temperature),
            top_p=float(top_p),
            top_k=int(top_k),
            model=str(model or qwen_llm.DEFAULT_MODEL),
            auto_unload=True,
        )
        return (result["text"],)


if os.path.isdir(DIST):
    routes.static("/studio/", DIST)

WEB_DIRECTORY = "./web"
NODE_CLASS_MAPPINGS = {"StudioLMStudioChat": StudioLMStudioChat}
NODE_DISPLAY_NAME_MAPPINGS = {"StudioLMStudioChat": "Studio LM Studio Chat"}
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
