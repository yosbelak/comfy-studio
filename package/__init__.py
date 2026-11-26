"""Comfy Studio: serves the studio web app from ComfyUI at /studio/ (same origin, so no CORS or proxy)."""
import asyncio
import hashlib
import os

import folder_paths
from aiohttp import web
from PIL import Image
from server import PromptServer

DIST = os.path.join(os.path.dirname(os.path.realpath(__file__)), "dist")
INDEX = os.path.join(DIST, "index.html")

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
        im = im.convert("RGB")
        im.thumbnail((size, size), Image.LANCZOS)
        tmp = out + ".tmp"
        im.save(tmp, "WEBP", quality=80)
        os.replace(tmp, out)


@routes.get("/studio/thumb")
async def studio_thumb(request):
    q = request.rel_url.query
    base = folder_paths.get_directory_by_type(q.get("type", "output"))
    if base is None:
        raise web.HTTPBadRequest(text="unknown type")
    base = os.path.abspath(base)
    path = os.path.abspath(os.path.join(base, os.path.normpath(q.get("subfolder", "")), os.path.basename(q.get("filename", ""))))
    # same containment rule as /view: nothing outside input/output/temp
    if os.path.commonpath([path, base]) != base or not os.path.isfile(path):
        raise web.HTTPNotFound()
    try:
        size = min(1024, max(64, int(q.get("size", "384"))))
    except ValueError:
        raise web.HTTPBadRequest(text="bad size")
    st = os.stat(path)
    out = os.path.join(THUMB_DIR, hashlib.sha1(f"{path}|{st.st_mtime_ns}|{size}".encode()).hexdigest() + ".webp")
    if not os.path.isfile(out):
        await asyncio.get_running_loop().run_in_executor(None, _make_thumb, path, out, size)
    # the key includes the file's mtime, so a cached thumbnail never goes stale
    return web.FileResponse(out, headers={"Cache-Control": "public, max-age=31536000, immutable"})

if os.path.isdir(DIST):
    routes.static("/studio/", DIST)

WEB_DIRECTORY = "./web"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
