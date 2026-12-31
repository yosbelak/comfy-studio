"""Comfy Studio: serves the studio web app from ComfyUI at /studio/ (same origin, so no CORS or proxy)."""
import asyncio
import hashlib
import importlib.util
import json
import os
import re
import shutil
import struct
import time
from pathlib import Path

import folder_paths
from aiohttp import web
from PIL import Image, ImageOps
from server import PromptServer

HERE = os.path.dirname(os.path.realpath(__file__))
DIST = os.path.join(HERE, "dist")
INDEX = os.path.join(DIST, "index.html")

DEFAULT_DATASETS_DIR = os.environ.get("STUDIO_DATASETS_DIR") or (r"G:\AI-Toolkit\datasets" if os.name == "nt" else "")
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SKIP_SUBDIRS = {"graph_presets", ".git", "__pycache__", ".thumbs", ".image_curator", "_latent_cache", "_trimmed_backup"}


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


# Small cached thumbnails for the filmstrip, gallery, and RefMod cards.
THUMB_DIR = os.path.join(folder_paths.get_user_directory(), "studio_thumbs")
THUMB_MAX_FILES = 2500
THUMB_MAX_BYTES = 256 * 1024 * 1024
THUMB_PRUNE_EVERY = 64
THUMB_PRUNE_INTERVAL = 300.0
_thumb_writes = 0
_last_thumb_prune = 0.0


def _prune_thumb_cache(max_files: int = THUMB_MAX_FILES, max_bytes: int = THUMB_MAX_BYTES) -> int:
    """Remove oldest cached WebP thumbnails whenever count or total byte size exceeds limits."""
    if not os.path.isdir(THUMB_DIR):
        return 0
    entries: list[tuple[float, int, str]] = []
    total_bytes = 0
    try:
        with os.scandir(THUMB_DIR) as it:
            for de in it:
                if not de.is_file() or not de.name.endswith(".webp"):
                    continue
                try:
                    st = de.stat()
                except OSError:
                    continue
                entries.append((st.st_mtime, st.st_size, de.path))
                total_bytes += st.st_size
    except OSError:
        return 0
    if len(entries) <= max_files and total_bytes <= max_bytes:
        return 0
    entries.sort(key=lambda x: x[0])  # oldest first
    removed = 0
    remaining = len(entries)
    for _, sz, p in entries:
        if remaining <= max_files and total_bytes <= max_bytes:
            break
        try:
            os.remove(p)
            removed += 1
            remaining -= 1
            total_bytes -= sz
        except OSError:
            pass
    return removed


def _make_thumb(src, out, size):
    global _thumb_writes, _last_thumb_prune
    os.makedirs(THUMB_DIR, exist_ok=True)
    with Image.open(src) as im:
        im.draft("RGB", (size, size))  # JPEG decodes straight at a reduced scale
        im = ImageOps.exif_transpose(im).convert("RGB")  # phone photos: upright, as LoadImage loads them
        im.thumbnail((size, size), Image.LANCZOS)
        tmp = out + ".tmp"
        im.save(tmp, "WEBP", quality=80)
        os.replace(tmp, out)
    _thumb_writes += 1
    now = time.monotonic()
    if _thumb_writes >= THUMB_PRUNE_EVERY or (now - _last_thumb_prune) >= THUMB_PRUNE_INTERVAL:
        _thumb_writes = 0
        _last_thumb_prune = now
        _prune_thumb_cache()


async def _serve_cached_thumb(path: str, size: int) -> web.FileResponse:
    st = os.stat(path)
    out = os.path.join(THUMB_DIR, hashlib.sha1(f"2|{path}|{st.st_mtime_ns}|{size}".encode()).hexdigest() + ".webp")
    if not os.path.isfile(out):
        await asyncio.get_running_loop().run_in_executor(None, _make_thumb, path, out, size)
    return web.FileResponse(out, headers={"Cache-Control": "public, max-age=31536000, immutable"})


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
    return await _serve_cached_thumb(path, size)


# ---------------------------------------------------------------------------
# RefMods library, thumbnails & AI-Toolkit dataset staging
# ---------------------------------------------------------------------------


def _models_root() -> str:
    m = getattr(folder_paths, "models_dir", None)
    if m:
        return os.path.abspath(m)
    return os.path.abspath(os.path.join(HERE, "..", "..", "models"))


def _refmod_dirs() -> list[str]:
    dirs: list[str] = []
    get_fp = getattr(folder_paths, "get_folder_paths", None)
    if callable(get_fp):
        try:
            for d in get_fp("refmods") or []:
                ad = os.path.abspath(d)
                if ad not in dirs:
                    dirs.append(ad)
        except Exception:
            pass
    fallback = os.path.join(_models_root(), "refmods")
    if fallback not in dirs:
        dirs.append(fallback)
    return dirs


def _primary_refmods_dir() -> str:
    d = _refmod_dirs()[0]
    os.makedirs(d, exist_ok=True)
    return d


def _is_clean_image_name(filename: str) -> bool:
    low = filename.lower()
    ext = os.path.splitext(low)[1]
    if ext not in IMAGE_EXTS:
        return False
    if ".thumbnail." in low or low.endswith(("_mask.png", "_mask.jpg", "_mask.webp", ".mask.png", ".mask.jpg")):
        return False
    return True


def _list_clean_images(folder: str, limit: int = 0) -> list[str]:
    if not os.path.isdir(folder):
        return []
    found: list[str] = []
    for root, subdirs, files in os.walk(folder):
        subdirs[:] = sorted(s for s in subdirs if not s.startswith((".", "_")) and s not in SKIP_SUBDIRS)
        for fn in sorted(files):
            if _is_clean_image_name(fn):
                found.append(os.path.join(root, fn))
                if limit and len(found) >= limit:
                    return found
    return found


def _read_safetensors_meta(path: str) -> dict | None:
    try:
        with open(path, "rb") as fp:
            head = fp.read(8)
            if len(head) < 8:
                return None
            n = struct.unpack("<Q", head)[0]
            if n <= 0 or n > 16 * 1024 * 1024:
                return None
            hdr = json.loads(fp.read(n))
    except Exception:
        return None
    meta = hdr.get("__metadata__") if isinstance(hdr, dict) else None
    if not isinstance(meta, dict):
        return None
    raw = meta.get("refmod_meta") or meta.get("audio_refmod_meta")
    if not raw:
        return None
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _find_refmod_stem(name: str) -> str | None:
    clean = (name or "").strip().replace("\\", "/").strip("/")
    if not clean or ".." in clean.split("/"):
        return None
    for d in _refmod_dirs():
        if not os.path.isdir(d):
            continue
        root = os.path.realpath(d)
        cand = os.path.realpath(os.path.join(d, clean + ".safetensors"))
        try:
            if os.path.commonpath([cand, root]) != root:
                continue
        except ValueError:
            continue
        if os.path.isfile(cand):
            return cand[: -len(".safetensors")]
    return None


def _find_refmod_thumb_file(stem: str, datasets_dir: str = "") -> str | None:
    for ext in (".webp", ".jpg", ".jpeg", ".png"):
        if os.path.isfile(stem + ext):
            return stem + ext
    refs_dir = stem + "_refs"
    if os.path.isdir(refs_dir):
        imgs = _list_clean_images(refs_dir, limit=1)
        if imgs:
            return imgs[0]
    if datasets_dir and os.path.isdir(datasets_dir):
        base = os.path.basename(stem)
        ds_cand = os.path.join(datasets_dir, base)
        if os.path.isdir(ds_cand):
            imgs = _list_clean_images(ds_cand, limit=1)
            if imgs:
                return imgs[0]
    return None


def _is_ignored_dataset_dir(dirname: str) -> bool:
    low = dirname.strip().lower()
    if not low or low.startswith((".", "_")):
        return True
    if low == "new folder" or low.startswith("not ready"):
        return True
    return False


def _scan_refmods_and_datasets(datasets_dir: str) -> dict:
    refmods: list[dict] = []
    seen_names: set[str] = set()
    for d in _refmod_dirs():
        if not os.path.isdir(d):
            continue
        for root, subdirs, files in os.walk(d):
            subdirs[:] = sorted(
                s for s in subdirs
                if s not in SKIP_SUBDIRS and not s.endswith("_refs") and not s.startswith(".")
            )
            for fn in sorted(files):
                if not fn.endswith(".safetensors"):
                    continue
                full = os.path.join(root, fn)
                stem = full[: -len(".safetensors")]
                rel_name = os.path.relpath(stem, d).replace("\\", "/")
                if rel_name in seen_names:
                    continue
                meta = _read_safetensors_meta(full)
                if not meta:
                    continue
                kind = str(meta.get("kind") or "")
                if kind not in ("image", "video", "audio", "bundle"):
                    continue
                seen_names.add(rel_name)
                tokens = 0
                frames = 0
                shape = None
                if kind == "bundle":
                    try:
                        members = json.loads(meta.get("members") or "[]") if isinstance(meta.get("members"), str) else (meta.get("members") or [])
                        for m in members:
                            mt = int(m.get("latent_t", 0))
                            mh = int(m.get("latent_h", 0))
                            mw = int(m.get("latent_w", 0))
                            tokens += mt * 2 if m.get("kind") == "audio" else mt * (mh // 2) * (mw // 2)
                            frames += mt
                    except Exception:
                        pass
                else:
                    try:
                        t = int(meta.get("latent_t", 0))
                        h = int(meta.get("latent_h", 0))
                        w = int(meta.get("latent_w", 0))
                        frames = t
                        shape = [t, h, w]
                        tokens = t * 2 if kind == "audio" else t * (h // 2) * (w // 2)
                    except Exception:
                        pass
                thumb_file = _find_refmod_thumb_file(stem, datasets_dir)
                try:
                    mtime = int(os.stat(full).st_mtime * 1000)
                except OSError:
                    mtime = 0
                refmods.append({
                    "name": rel_name,
                    "kind": kind,
                    "tokens": tokens,
                    "frames": frames,
                    "shape": shape,
                    "mode": str(meta.get("mode") or ""),
                    "pool": str(meta.get("pool") or ""),
                    "concept": str(meta.get("concept_type") or "generic"),
                    "description": str(meta.get("description") or ""),
                    "hasThumb": bool(thumb_file),
                    "mtime": mtime,
                })

    built_basenames = {r["name"].split("/")[-1].lower() for r in refmods}
    datasets: list[dict] = []
    ds_exists = bool(datasets_dir and os.path.isdir(datasets_dir))
    if ds_exists:
        try:
            entries = sorted(os.listdir(datasets_dir), key=lambda s: s.lower())
        except OSError:
            entries = []
        for entry in entries:
            if _is_ignored_dataset_dir(entry):
                continue
            full_ds = os.path.join(datasets_dir, entry)
            if not os.path.isdir(full_ds):
                continue
            imgs = _list_clean_images(full_ds)
            if not imgs:
                continue
            datasets.append({
                "name": entry,
                "imageCount": len(imgs),
                "built": entry.lower() in built_basenames,
                "hasThumb": True,
            })

    return {
        "refmods": refmods,
        "datasets": datasets,
        "datasetsDir": datasets_dir,
        "datasetsExists": ds_exists,
    }


@routes.get("/studio/refmods")
async def studio_refmods_list(request):
    ds_dir = (request.rel_url.query.get("datasets_dir") or DEFAULT_DATASETS_DIR or "").strip()
    data = await asyncio.get_running_loop().run_in_executor(None, _scan_refmods_and_datasets, ds_dir)
    return web.json_response(data)


@routes.get("/studio/refmod/thumb")
async def studio_refmod_thumb(request):
    q = request.rel_url.query
    name = (q.get("name") or "").strip()
    source = (q.get("source") or "refmod").strip()
    ds_dir = (q.get("datasets_dir") or DEFAULT_DATASETS_DIR or "").strip()
    try:
        size = min(768, max(64, int(q.get("size", "320"))))
    except ValueError:
        raise web.HTTPBadRequest(text="bad size")

    thumb_path: str | None = None
    if source == "dataset":
        if not ds_dir or not os.path.isdir(ds_dir) or not name or "/" in name or "\\" in name or name in (".", ".."):
            raise web.HTTPNotFound()
        root = os.path.realpath(ds_dir)
        target_dir = os.path.realpath(os.path.join(ds_dir, name))
        try:
            if os.path.commonpath([target_dir, root]) != root or not os.path.isdir(target_dir):
                raise web.HTTPNotFound()
        except ValueError:
            raise web.HTTPNotFound()
        imgs = _list_clean_images(target_dir, limit=1)
        thumb_path = imgs[0] if imgs else None
    else:
        stem = _find_refmod_stem(name)
        if stem:
            thumb_path = _find_refmod_thumb_file(stem, ds_dir)

    if not thumb_path or not os.path.isfile(thumb_path):
        raise web.HTTPNotFound()
    return await _serve_cached_thumb(thumb_path, size)


def _sanitize_refmod_name(raw: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (raw or "").strip()).strip(" .")
    if not cleaned or cleaned in (".", "..") or cleaned.endswith("_refs"):
        raise ValueError("Invalid RefMod name")
    return cleaned


def _curate_and_stage_images(src_files: list[str], stage_dir: str, max_items: int) -> int:
    valid: list[tuple[str, int, int, str]] = []
    for p in src_files:
        try:
            with Image.open(p) as im:
                w, h = im.size
                orient_tag = im.getexif().get(0x0112, 1)
                if orient_tag in (5, 6, 7, 8):
                    w, h = h, w
            if w >= 128 and h >= 128:
                bucket = "portrait" if h > w * 1.08 else "landscape" if w > h * 1.08 else "square"
                valid.append((p, w, h, bucket))
        except Exception:
            continue

    if not valid:
        raise ValueError("No readable images (>=128px) found to build RefMod.")

    # Match dominant orientation when possible so the first photo's aspect canvas fits the stack without harsh center-cropping
    counts: dict[str, int] = {"portrait": 0, "landscape": 0, "square": 0}
    for _, _, _, b in valid:
        counts[b] += 1
    dominant = max(counts, key=lambda k: counts[k])
    filtered = [x for x in valid if x[3] == dominant]
    pool = filtered if len(filtered) >= min(4, max(1, max_items // 2)) else valid

    if len(pool) > max_items:
        step = (len(pool) - 1) / max(1, max_items - 1)
        indices = sorted({round(i * step) for i in range(max_items)})
        picked = [pool[i] for i in indices[:max_items]]
    else:
        picked = pool

    # Put a crisp, high-resolution representative frame first (anchors stack aspect & size)
    best_idx = max(range(len(picked)), key=lambda idx: min(picked[idx][1], picked[idx][2]))
    if best_idx > 0:
        picked = [picked[best_idx], *picked[:best_idx], *picked[best_idx + 1 :]]

    tmp_dir = stage_dir + ".staging_tmp"
    if os.path.exists(tmp_dir):
        shutil.rmtree(tmp_dir, ignore_errors=True)
    os.makedirs(tmp_dir, exist_ok=True)
    for idx, (src_path, _, _, _) in enumerate(picked, start=1):
        ext = os.path.splitext(src_path)[1].lower() or ".jpg"
        safe_base = re.sub(r"[^A-Za-z0-9._-]+", "_", os.path.splitext(os.path.basename(src_path))[0])[:64]
        dst = os.path.join(tmp_dir, f"{idx:02d}_{safe_base}{ext}")
        shutil.copy2(src_path, dst)

    if os.path.exists(stage_dir):
        shutil.rmtree(stage_dir, ignore_errors=True)
    os.replace(tmp_dir, stage_dir)
    return len(picked)


@routes.post("/studio/refmod/stage-dataset")
async def studio_stage_dataset(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "JSON body must be an object"}, status=400)

    try:
        safe_name = _sanitize_refmod_name(str(body.get("name") or body.get("dataset") or ""))
    except ValueError as e:
        return web.json_response({"error": str(e)}, status=400)

    max_items = max(1, min(64, int(body.get("maxItems") or 24)))
    uploaded_files = body.get("uploadedFiles")
    src_files: list[str] = []

    if isinstance(uploaded_files, list) and uploaded_files:
        for item in uploaded_files:
            if not isinstance(item, dict):
                continue
            try:
                resolved = _resolve_comfy_file(
                    str(item.get("type") or "input"),
                    str(item.get("subfolder") or ""),
                    str(item.get("filename") or ""),
                )
                if _is_clean_image_name(resolved):
                    src_files.append(resolved)
            except web.HTTPException:
                continue
    else:
        dataset = str(body.get("dataset") or "").strip()
        ds_dir = str(body.get("datasetsDir") or DEFAULT_DATASETS_DIR or "").strip()
        if not dataset or "/" in dataset or "\\" in dataset or dataset in (".", ".."):
            return web.json_response({"error": "Invalid dataset folder name"}, status=400)
        if not ds_dir or not os.path.isdir(ds_dir):
            return web.json_response({"error": f"Datasets directory not found: {ds_dir}"}, status=404)
        root = os.path.realpath(ds_dir)
        target = os.path.realpath(os.path.join(ds_dir, dataset))
        try:
            if os.path.commonpath([target, root]) != root or not os.path.isdir(target):
                return web.json_response({"error": f"Dataset not found: {dataset}"}, status=404)
        except ValueError:
            return web.json_response({"error": "Dataset path outside datasets root"}, status=400)
        src_files = _list_clean_images(target)

    if not src_files:
        return web.json_response({"error": "No valid images found in source"}, status=400)

    stage_dir = os.path.join(_primary_refmods_dir(), f"{safe_name}_refs")
    try:
        staged_count = await asyncio.get_running_loop().run_in_executor(
            None, _curate_and_stage_images, src_files, stage_dir, max_items
        )
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)

    return web.json_response({
        "name": safe_name,
        "stageDir": stage_dir,
        "count": staged_count,
    })


def _save_refmod_cover(src_path: str, dst_webp: str) -> None:
    with Image.open(src_path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((768, 768), Image.LANCZOS)
        tmp = dst_webp + ".tmp"
        im.save(tmp, "WEBP", quality=86)
        os.replace(tmp, dst_webp)


@routes.post("/studio/refmod/cover")
async def studio_refmod_cover(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "JSON body must be an object"}, status=400)

    name = str(body.get("name") or "").strip()
    image = body.get("image")
    if not name or not isinstance(image, dict) or not image.get("filename"):
        return web.json_response({"error": "name and image are required"}, status=400)

    stem = _find_refmod_stem(name)
    if not stem:
        return web.json_response({"error": f"RefMod not found: {name}"}, status=404)

    src_path = _resolve_comfy_file(
        str(image.get("type") or "output"),
        str(image.get("subfolder") or ""),
        str(image.get("filename") or ""),
    )
    dst_webp = stem + ".webp"
    try:
        await asyncio.get_running_loop().run_in_executor(None, _save_refmod_cover, src_path, dst_webp)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)

    return web.json_response({"ok": True, "name": name, "cover": os.path.basename(dst_webp)})


# ---------------------------------------------------------------------------
# Cross-device disk output browser (/studio/outputs)
# ---------------------------------------------------------------------------

_BADGE_FROM_NAME_RE = re.compile(
    r"^((?:K2-(?:TURBO|RAW|I2I(?:-SR)?)|H3-(?:IMG|K2|REF|MOD|REF-MOD)(?:-K2)?(?:-SR)?|KANDINSKY-SR|UPSCALE))(?:_|\b)",
    re.IGNORECASE,
)


def _extract_output_meta(path: str, filename: str) -> dict:
    """Fast header/metadata peek for a saved output image (PNG studio/prompt chunks or JPEG EXIF)."""
    width = 0
    height = 0
    prompt_text = ""
    badge = ""
    profile = ""
    refmods: list[str] = []

    m = _BADGE_FROM_NAME_RE.match(filename)
    if m:
        badge = m.group(1).upper()
        profile = "krea2" if badge.startswith("K2") else "h3" if badge.startswith("H3") else ""

    try:
        with Image.open(path) as im:
            width, height = im.size
            info = im.info or {}
            # 1. Comfy Studio embedded request metadata (PNG extra_pnginfo)
            raw_studio = info.get("studio")
            if isinstance(raw_studio, str) and raw_studio.startswith("{"):
                try:
                    st_data = json.loads(raw_studio)
                    if isinstance(st_data, dict):
                        prompt_text = str(st_data.get("positive") or st_data.get("img2img", {}).get("caption") or "").strip()
                        if st_data.get("profile") in ("krea2", "h3"):
                            profile = st_data["profile"]
                        for rm in (st_data.get("h3") or {}).get("refMods") or []:
                            if isinstance(rm, dict) and rm.get("enabled") and rm.get("name"):
                                refmods.append(str(rm.get("label") or str(rm["name"]).split("/")[-1]))
                except Exception:
                    pass

            # 2. Standard ComfyUI PNG `prompt` JSON graph fallback
            if not prompt_text and isinstance(info.get("prompt"), str):
                try:
                    pg = json.loads(info["prompt"])
                    if isinstance(pg, dict):
                        for node in pg.values():
                            if not isinstance(node, dict):
                                continue
                            ct = node.get("class_type", "")
                            inp = node.get("inputs") or {}
                            if ct in ("MiniMaxH3ImageConditioning", "MiniMaxH3RefModTextEncode") and isinstance(inp.get("prompt"), str) and inp["prompt"].strip():
                                prompt_text = inp["prompt"].strip()
                                profile = profile or "h3"
                                break
                            if ct == "CLIPTextEncode" and isinstance(inp.get("text"), str) and inp["text"].strip():
                                title = str((node.get("_meta") or {}).get("title") or "").lower()
                                if "negative" not in title:
                                    prompt_text = inp["text"].strip()
                                    break
                except Exception:
                    pass

            # 3. JPEG EXIF UserComment / ImageDescription (SaveImageDSLRExif writes ComfyUI JSON here)
            if not prompt_text:
                try:
                    exif = im.getexif()
                    if exif:
                        candidates = [exif.get(270)]
                        exif_ifd = exif.get_ifd(0x8769)
                        if exif_ifd:
                            candidates.append(exif_ifd.get(37510))
                        for raw in candidates:
                            if isinstance(raw, bytes):
                                raw = raw.removeprefix(b"ASCII\x00\x00\x00").removeprefix(b"UNICODE\x00").decode("utf-8", errors="ignore")
                            if not isinstance(raw, str) or not raw.strip():
                                continue
                            s = raw.strip()
                            if s.startswith("{"):
                                try:
                                    parsed = json.loads(s)
                                    if isinstance(parsed, dict):
                                        if isinstance(parsed.get("studio"), dict):
                                            st_d = parsed["studio"]
                                            prompt_text = str(st_d.get("positive") or (st_d.get("img2img") or {}).get("caption") or "").strip()
                                            if st_d.get("profile") in ("krea2", "h3"):
                                                profile = st_d["profile"]
                                        elif isinstance(parsed.get("positive"), str):
                                            prompt_text = parsed["positive"].strip()
                                        if prompt_text:
                                            break
                                except Exception:
                                    pass
                            elif len(s) > 4 and not s.startswith("ComfyUI"):
                                prompt_text = s
                                break
                except Exception:
                    pass
    except Exception:
        pass

    return {
        "width": width,
        "height": height,
        "badge": badge or "OUTPUT",
        "profile": profile or ("h3" if badge.startswith("H3") else "krea2"),
        "prompt": prompt_text[:1000],
        "refMods": refmods,
    }


def _scan_disk_outputs(prefix: str, query: str, offset: int, limit: int) -> dict:
    out_root = folder_paths.get_directory_by_type("output")
    if not out_root or not os.path.isdir(out_root):
        return {"items": [], "total": 0, "offset": offset, "limit": limit, "hasMore": False}
    out_root = os.path.abspath(out_root)

    scan_dir = out_root
    if prefix and prefix != "all":
        clean_prefix = prefix.strip().replace("\\", "/").strip("/")
        if clean_prefix and ".." not in clean_prefix.split("/"):
            cand = os.path.abspath(os.path.join(out_root, clean_prefix))
            try:
                if os.path.commonpath([cand, out_root]) == out_root and os.path.isdir(cand):
                    scan_dir = cand
            except ValueError:
                pass

    files: list[tuple[float, int, str, str, str]] = []
    for root, subdirs, fnames in os.walk(scan_dir):
        subdirs[:] = [s for s in subdirs if not s.startswith(".") and s not in SKIP_SUBDIRS]
        rel_sub = os.path.relpath(root, out_root).replace("\\", "/")
        if rel_sub == ".":
            rel_sub = ""
        for fn in fnames:
            if not _is_clean_image_name(fn):
                continue
            full = os.path.join(root, fn)
            try:
                st = os.stat(full)
            except OSError:
                continue
            files.append((st.st_mtime, st.st_size, full, rel_sub, fn))

    files.sort(key=lambda x: x[0], reverse=True)
    q_low = (query or "").strip().lower()

    if not q_low:
        total = len(files)
        page = files[offset : offset + limit]
        items = []
        for mtime, sz, full, sub, fn in page:
            meta = _extract_output_meta(full, fn)
            items.append({
                "filename": fn,
                "subfolder": sub,
                "type": "output",
                "mtime": int(mtime * 1000),
                "size": sz,
                **meta,
            })
        return {"items": items, "total": total, "offset": offset, "limit": limit, "hasMore": offset + len(items) < total}

    # With search query: cap deep metadata scan to newest 600 files so LAN requests stay fast
    matched = []
    for mtime, sz, full, sub, fn in files[:600]:
        hay_fast = f"{sub}/{fn}".lower()
        meta = _extract_output_meta(full, fn)
        hay_full = f"{hay_fast} {meta['badge']} {meta['prompt']} {' '.join(meta['refMods'])}".lower()
        if q_low in hay_full:
            matched.append({
                "filename": fn,
                "subfolder": sub,
                "type": "output",
                "mtime": int(mtime * 1000),
                "size": sz,
                **meta,
            })
    total = len(matched)
    page_items = matched[offset : offset + limit]
    return {"items": page_items, "total": total, "offset": offset, "limit": limit, "hasMore": offset + len(page_items) < total}


@routes.get("/studio/outputs")
async def studio_outputs(request):
    q = request.rel_url.query
    prefix = (q.get("prefix") or "studio").strip()
    query = (q.get("q") or "").strip()
    try:
        offset = max(0, int(q.get("offset", "0")))
        limit = min(200, max(1, int(q.get("limit", "60"))))
    except ValueError:
        raise web.HTTPBadRequest(text="bad offset/limit")
    data = await asyncio.get_running_loop().run_in_executor(None, _scan_disk_outputs, prefix, query, offset, limit)
    return web.json_response(data)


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
