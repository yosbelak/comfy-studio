"""Self-check for the /studio/ routes without starting ComfyUI.

Run from the packaged folder with ComfyUI's Python:  python tests/test_routes.py
"""
import asyncio
import io
import importlib.util
import os
import sys
import tempfile
import types

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


TMP = tempfile.mkdtemp(prefix="studio_test_")


def load_package(routes):
    # stand-in for ComfyUI's server module: only PromptServer.instance.routes is used
    fake = types.ModuleType("server")
    fake.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=routes))
    sys.modules["server"] = fake
    # and for folder_paths: an output dir and a user dir in a temp folder
    fp = types.ModuleType("folder_paths")
    fp.get_user_directory = lambda: os.path.join(TMP, "user")
    fp.get_directory_by_type = lambda t: os.path.join(TMP, "output") if t == "output" else None
    sys.modules["folder_paths"] = fp
    spec = importlib.util.spec_from_file_location("comfy_studio", os.path.join(HERE, "__init__.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


async def main():
    routes = web.RouteTableDef()
    mod = load_package(routes)
    assert mod.NODE_CLASS_MAPPINGS == {} and mod.WEB_DIRECTORY == "./web"
    app = web.Application()
    app.add_routes(routes)
    async with TestClient(TestServer(app)) as client:
        r = await client.get("/studio", allow_redirects=False)
        assert r.status == 302 and r.headers["Location"] == "/studio/", r.status
        r = await client.get("/studio/")
        html = await r.text()
        assert r.status == 200 and "<div id=\"root\">" in html, r.status
        assert r.headers.get("Cache-Control") == "no-cache"
        assets = os.listdir(os.path.join(HERE, "dist", "assets"))
        for name in assets:
            assert f"./assets/{name}" in html, name
            r = await client.get(f"/studio/assets/{name}")
            assert r.status == 200, (name, r.status)
        r = await client.get("/studio/favicon.svg")
        assert r.status == 200
        r = await client.get("/studio/../__init__.py")
        assert r.status in (403, 404), r.status
        # the old LM Studio relay is gone
        r = await client.get("/studio/lms/models")
        assert r.status == 404, r.status
        # thumbnails: shrunk, cached, and nothing outside the type's folder
        os.makedirs(os.path.join(TMP, "output", "sub"))
        Image.new("RGB", (1200, 800), (200, 40, 40)).save(os.path.join(TMP, "output", "sub", "a.png"))
        r = await client.get("/studio/thumb", params={"filename": "a.png", "subfolder": "sub", "type": "output", "size": "256"})
        assert r.status == 200 and "immutable" in r.headers["Cache-Control"], r.status
        assert Image.open(io.BytesIO(await r.read())).size == (256, 171)
        assert len(os.listdir(os.path.join(TMP, "user", "studio_thumbs"))) == 1
        r = await client.get("/studio/thumb", params={"filename": "a.png", "subfolder": "sub", "type": "output", "size": "256"})
        assert r.status == 200 and len(os.listdir(os.path.join(TMP, "user", "studio_thumbs"))) == 1  # cache hit
        for params in ({"filename": "__init__.py", "subfolder": "..", "type": "output"}, {"filename": "a.png", "subfolder": "sub", "type": "models"}):
            r = await client.get("/studio/thumb", params=params)
            assert r.status in (400, 404), (params, r.status)
    print(f"ok: /studio/ serves index + {len(assets)} assets")


asyncio.run(main())
