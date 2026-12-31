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
    # and for folder_paths: output, input, models, and user dirs in a temp folder
    fp = types.ModuleType("folder_paths")
    fp.models_dir = os.path.join(TMP, "models")
    fp.get_user_directory = lambda: os.path.join(TMP, "user")
    fp.get_folder_paths = lambda k: [os.path.join(TMP, "models", "refmods")] if k == "refmods" else []
    fp.get_directory_by_type = lambda t: os.path.join(TMP, t) if t in ("output", "input") else None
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
        entry_hits = 0
        for name in assets:
            if f"./assets/{name}" in html:
                entry_hits += 1
            r = await client.get(f"/studio/assets/{name}")
            assert r.status == 200, (name, r.status)
        assert entry_hits >= 2, (entry_hits, assets)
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

        # RefMods listing, thumbnail serving & AI-Toolkit dataset staging
        import json, struct
        refmods_dir = os.path.join(TMP, "models", "refmods")
        datasets_dir = os.path.join(TMP, "datasets")
        os.makedirs(os.path.join(refmods_dir, "Asa_refs"), exist_ok=True)
        os.makedirs(os.path.join(datasets_dir, "Asa"), exist_ok=True)
        os.makedirs(os.path.join(datasets_dir, "wonyoung"), exist_ok=True)
        os.makedirs(os.path.join(datasets_dir, "Not Ready"), exist_ok=True)
        Image.new("RGB", (600, 900), (80, 120, 200)).save(os.path.join(refmods_dir, "Asa_refs", "01_shot.jpg"))
        Image.new("RGB", (600, 900), (90, 130, 210)).save(os.path.join(datasets_dir, "Asa", "img1.jpg"))
        for k in range(5):
            Image.new("RGB", (800, 1200), (100 + k, 80, 160)).save(os.path.join(datasets_dir, "wonyoung", f"shot_{k}.jpg"))
        Image.new("RGB", (400, 400)).save(os.path.join(datasets_dir, "wonyoung", "shot_0.thumbnail.jpg"))
        Image.new("RGB", (800, 800)).save(os.path.join(datasets_dir, "Not Ready", "skip.jpg"))

        hdr = json.dumps({
            "__metadata__": {
                "refmod_meta": json.dumps({
                    "name": "Asa",
                    "kind": "video",
                    "latent_t": 24,
                    "latent_h": 42,
                    "latent_w": 28,
                    "mode": "encode",
                    "pool": "full-res 448x672px",
                    "concept_type": "identity",
                    "description": "RefMod dataset Asa",
                })
            },
            "latent": {"dtype": "F16", "shape": [1, 24, 24, 42, 28], "data_offsets": [0, 0]},
        }).encode("utf-8")
        with open(os.path.join(refmods_dir, "Asa.safetensors"), "wb") as fp_st:
            fp_st.write(struct.pack("<Q", len(hdr)) + hdr)

        r = await client.get("/studio/refmods", params={"datasets_dir": datasets_dir})
        assert r.status == 200, r.status
        rm_data = await r.json()
        assert [m["name"] for m in rm_data["refmods"]] == ["Asa"], rm_data
        assert rm_data["refmods"][0]["tokens"] == 24 * 21 * 14 and rm_data["refmods"][0]["hasThumb"] is True
        assert [(d["name"], d["built"], d["imageCount"]) for d in rm_data["datasets"]] == [("Asa", True, 1), ("wonyoung", False, 5)], rm_data["datasets"]

        r = await client.get("/studio/refmod/thumb", params={"name": "Asa", "source": "refmod", "size": "240"})
        assert r.status == 200 and Image.open(io.BytesIO(await r.read())).size == (160, 240)
        r = await client.get("/studio/refmod/thumb", params={"name": "wonyoung", "source": "dataset", "datasets_dir": datasets_dir, "size": "240"})
        assert r.status == 200 and Image.open(io.BytesIO(await r.read())).size == (160, 240)
        r = await client.get("/studio/refmod/thumb", params={"name": "../Asa", "source": "dataset", "datasets_dir": datasets_dir})
        assert r.status == 404

        r = await client.post("/studio/refmod/stage-dataset", json={"dataset": "wonyoung", "name": "wonyoung", "datasetsDir": datasets_dir, "maxItems": 3})
        assert r.status == 200, await r.text()
        staged = await r.json()
        assert staged["name"] == "wonyoung" and staged["count"] == 3 and os.path.isdir(staged["stageDir"])
        assert len(os.listdir(staged["stageDir"])) == 3

        # Set custom RefMod cover from an existing output image
        r = await client.post("/studio/refmod/cover", json={"name": "Asa", "image": {"filename": "a.png", "subfolder": "sub", "type": "output"}})
        assert r.status == 200, await r.text()
        assert os.path.isfile(os.path.join(refmods_dir, "Asa.webp"))

        # Cross-device disk output scanner (/studio/outputs) with PNG embedded studio metadata
        from PIL.PngImagePlugin import PngInfo
        studio_out = os.path.join(TMP, "output", "studio", "2026-12-31")
        os.makedirs(studio_out, exist_ok=True)
        pnginfo = PngInfo()
        pnginfo.add_text("studio", json.dumps({"profile": "h3", "positive": "A lantern portrait in rain", "h3": {"refMods": [{"name": "Asa", "label": "Asa", "enabled": True}]}}))
        Image.new("RGB", (1024, 1536), (120, 60, 40)).save(os.path.join(studio_out, "H3-MOD-SR_00001_.png"), pnginfo=pnginfo)
        r = await client.get("/studio/outputs", params={"prefix": "studio", "limit": "20"})
        assert r.status == 200, await r.text()
        out_data = await r.json()
        assert out_data["total"] == 1 and out_data["items"][0]["badge"] == "H3-MOD-SR", out_data
        assert "lantern" in out_data["items"][0]["prompt"] and out_data["items"][0]["refMods"] == ["Asa"], out_data
        r = await client.get("/studio/outputs", params={"prefix": "studio", "q": "lantern"})
        assert (await r.json())["total"] == 1
        r = await client.get("/studio/outputs", params={"prefix": "studio", "q": "nomatch_xyz"})
        assert (await r.json())["total"] == 0

        # Thumbnail cache pruning enforces max_files cleanly
        for k in range(5):
            p = os.path.join(mod.THUMB_DIR, f"old_{k}.webp")
            with open(p, "wb") as fp_w:
                fp_w.write(b"x" * 128)
            os.utime(p, (1000 + k, 1000 + k))
        pruned = mod._prune_thumb_cache(max_files=2, max_bytes=10_000_000)
        assert pruned >= 3 and len([f for f in os.listdir(mod.THUMB_DIR) if f.endswith(".webp")]) == 2
    print(f"ok: /studio/ serves index + {len(assets)} assets + /studio/llm/* + /studio/refmods* + /studio/outputs")


asyncio.run(main())
