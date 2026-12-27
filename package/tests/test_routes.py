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
    assert "StudioLMStudioChat" in mod.NODE_CLASS_MAPPINGS and mod.WEB_DIRECTORY == "./web"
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
        # a phone photo is stored sideways plus a rotation tag: its thumbnail stands upright, as LoadImage shows it
        exif = Image.Exif()
        exif[0x0112] = 6
        Image.new("RGB", (400, 300)).save(os.path.join(TMP, "output", "sub", "phone.jpg"), exif=exif)
        r = await client.get("/studio/thumb", params={"filename": "phone.jpg", "subfolder": "sub", "type": "output", "size": "200"})
        assert Image.open(io.BytesIO(await r.read())).size == (150, 200)
        # Qwen3.8 27B LM Studio routes: status + chat validation + mocked completion
        r = await client.get("/studio/llm/status")
        assert r.status == 200, r.status
        st = await r.json()
        assert "available" in st and "model" in st, st
        r = await client.post("/studio/llm/chat", json={"prompt": ""})
        assert r.status == 400, r.status
        orig_chat = mod.qwen_llm.chat_completion
        try:
            seen = {}
            def fake_chat(**kw):
                seen.update(kw)
                return {"text": "A dense paragraph.", "model": kw["model"], "ms": 42}
            mod.qwen_llm.chat_completion = fake_chat
            r = await client.post("/studio/llm/chat", json={"prompt": "Describe", "image": {"filename": "a.png", "subfolder": "sub", "type": "output"}})
            assert r.status == 200, r.status
            body = await r.json()
            assert body["text"] == "A dense paragraph." and seen["image_path"].name == "a.png", (body, seen)
            # queueable ComfyUI node StudioLMStudioChat
            seen.clear()
            node = mod.NODE_CLASS_MAPPINGS["StudioLMStudioChat"]()
            out_tuple = node.run(prompt="Seed:\ncafe", model="llama-joycaption-beta-one-hf-llava", system="sys", seed=123)
            assert out_tuple == ("A dense paragraph.",) and seen["model"] == "llama-joycaption-beta-one-hf-llava", (out_tuple, seen)
        finally:
            mod.qwen_llm.chat_completion = orig_chat
        # model matching never picks JoyCaption's vision projector (it contains the model name)
        m = mod.qwen_llm._match_model
        ids = ["llama-joycaption-beta-one-hf-llava-mmproj", "llama-joycaption-beta-one-hf-llava", "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic"]
        assert m(ids, "llama-joycaption-beta-one-hf-llava") == ids[1]
        assert m(ids, "joycaption") == ids[1]
        assert m(ids[:1], "llama-joycaption-beta-one-hf-llava") is None
        assert m(ids, "qwen3.8-27b") == ids[2]
        # a model resolves by exact modelKey OR by publisher/path metadata
        res = mod.qwen_llm._resolve_model_from_items
        sample_items = [
            {"modelKey": "qwen3.8-27b-instruct", "publisher": "someone", "path": "someone/Qwen3.8-27B-GGUF/Qwen3.8-27B-Q4_K_M.gguf", "vision": True},
            {"modelKey": "h3-rewriter-heretic-q4", "publisher": "mradermacher", "path": "mradermacher/minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic-GGUF/model.gguf", "vision": True},
        ]
        assert res(sample_items, "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic") == "h3-rewriter-heretic-q4"
        assert res([{"modelKey": "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic", "vision": True}], "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic") == "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic"
        assert res(sample_items[:1], "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic") == "minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic"
    print(f"ok: /studio/ serves index + {len(assets)} assets + /studio/llm/*")


asyncio.run(main())
