# Comfy Studio — Requirements

Everything needed to run **Comfy Studio** (as a ComfyUI custom node at `/studio/`, as a Windows Tauri desktop app, or from source), broken down by feature.

> **Recommended Windows Setup:** Install ComfyUI using **[ComfyUI-Easy-Install by Tavris1](https://github.com/Tavris1/ComfyUI-Easy-Install)** — a portable one-click installer that sets up Python 3.12, Git, PyTorch/CUDA, ComfyUI, and optional accelerators automatically.

---

## 1. Core Runtime

| Component | Requirement | Notes |
| --- | --- | --- |
| **ComfyUI** | **v0.45.0+** (tested on **v0.46.3**) | Krea 2 requires ≥ v0.37; `MiniMaxH3ImageConditioning` requires ≥ v0.45. |
| **Python** | **3.12** (ComfyUI's own Python) | `ComfyUI-Studio` itself has **zero extra `pip` dependencies** (uses Python stdlib + ComfyUI's `aiohttp`, `Pillow`, and `numpy`). |
| **PyTorch / CUDA** | PyTorch with CUDA (pinned desktop engine: `2.14.1` `cu130`) | NVIDIA RTX 30-series+ recommended for `int8_convrot` models, Triton fast kernels, and `comfy-kitchen` attention. |
| **GPU VRAM** | **12 GB** minimum · **24 GB** recommended (RTX 3090 / 4090) | 24 GB handles 4 MP H3 Image, Krea 2 refine, SeedVR2 7B, and Kandinsky ImageSR 2.0 4x comfortably. |
| **System RAM** | **32 GB** minimum · **64 GB** recommended | Required for offloading Qwen3-VL 32B (H3 encoder) and multi-stage model swaps (`H3 → Krea 2 + Kandinsky SR`). |
| **Browser** | Modern Chromium / Firefox / Safari | Installable as a PWA on iOS, Android, and desktop (HTTPS / `tailscale serve` required for PWA install on Android & LAN). |

---

## 2. ComfyUI Nodes (Core vs. Custom)

### Core ComfyUI Nodes (No Custom Packs Required)

| Feature | Core Nodes Used |
| --- | --- |
| **Krea 2 (T2I / Img2Img / Denoise)** | `UNETLoader`, `CLIPLoader` (`type: krea2`), `VAELoader`, `CLIPTextEncode`, `ConditioningZeroOut`, `EmptyLatentImage`, `LoadImage`, `ImageScale`, `VAEEncode`, `RepeatLatentBatch`, `LoraLoaderModelOnly`, `ModelSamplingAuraFlow`, `ModelAttentionBackend`, `KSampler`, `VAEDecode`, `SaveImage` |
| **H3 Image & H3 → Krea 2 Refine** | All of the above + `MiniMaxH3ImageConditioning`, `CLIPLoader` (`type: minimax`) |
| **Interrogate / Modify / Expand (Local)** | `LoadImage`, `CLIPLoader` (`type: moss_image`), `TextGenerate`, `PreviewAny` |
| **Upscale (SeedVR2)** | `LoadImage`, `ResizeImageMaskNode`, `SeedVR2Preprocess`, `UNETLoader`, `VAELoader`, `VAEEncodeTiled`, `SeedVR2Conditioning`, `KSampler`, `VAEDecodeTiled`, `SeedVR2PostProcessing`, `SaveImage` |
| **Downsize (Kandinsky SR final step)** | `ImageScaleToTotalPixels` |

### Custom Node Packs (By Feature)

| Custom Node Pack | Required For | Nodes Used |
| --- | --- | --- |
| **`ComfyUI-Studio`** *(this package)* | Serving `/studio/`, bounded `/studio/thumb` cache, `/studio/refmods*`, `/studio/outputs` disk browser, LM Studio bridge | `StudioLMStudioChat` + `/studio/*` routes |
| **`ComfyUI-MiniMaxH3Mod`** *(optional)* | **H3 RefMods** library, direct/tag-bound identity injection, and AI-Toolkit dataset/photo RefMod extraction | `MiniMaxH3RefModsLoader`, `MiniMaxH3RefModApply`, `MiniMaxH3RefModTextEncode`, `MiniMaxH3RefModFolderLoader`, `MiniMaxH3RefModExtract` |
| **`ComfyUI-KandinskySR`** ([PedroMarinhoDev/ComfyUI-KandinskySR](https://github.com/PedroMarinhoDev/ComfyUI-KandinskySR)) | **Kandinsky ImageSR 2.0** (used in `H3 Image` SR toggle and Canvas Upscale popover) | `KandinskyImageSRLoader`, `KandinskyImageSRUpscale` |
| **`ComfyUI-DSLRExif`** *(optional)* | **Preferences → Camera EXIF** (saves every render as one JPG with DSLR EXIF and the ComfyUI workflow, instead of a PNG) | `SaveImageDSLRExif` |

---

## 3. Model Files & Folder Layout

All paths are relative to `ComfyUI/models/`. Comfy Studio automatically discovers installed files via `/object_info` and falls back to matching files if your exact filename differs.

### Engine 1 — Krea 2 (`RAW` / `Turbo` / `Img2Img` / `Denoise`)

| Role | Folder | Default / Reference File |
| --- | --- | --- |
| Diffusion model (UNET) | `models/diffusion_models/KREA2/` | Any Krea 2 checkpoint (e.g. `realismByStableYogi_v30INT8FP8Extended_int8.safetensors`, `finepornV5INT8FP8_v5INT8.safetensors`) |
| Text encoder | `models/text_encoders/` | `qwen3vl_4b_uncensored_int8_convrot.safetensors` (`CLIPLoader` type `krea2`) |
| VAE | `models/vae/` | `krea2RealVae_v10.safetensors` (or `wan_2.1_vae.safetensors` / Qwen-Image VAE) |
| Turbo distill LoRA *(optional)* | `models/loras/` | `NEW/krea2_turbo_4step_rank_64_lora_latest.safetensors` (for 4-step drafts) |

### Engine 2 — H3 Image (`Editorial 4 MP` / `H3 → Krea 2 Refine` / `+ Kandinsky SR 2.0`)

| Role | Folder | Default / Reference File |
| --- | --- | --- |
| Diffusion model (UNET) | `models/diffusion_models/h3/` | `minimax_h3_image_pruned_int8_convrot.safetensors` |
| Text encoder | `models/text_encoders/` | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` (`CLIPLoader` type `minimax`) |
| VAE | `models/vae/` | `p-h3-image_vae_int8_convrot.safetensors` |
| Krea 2 Refine *(optional)* | *(uses Engine 1 files)* | Krea 2 UNET + `qwen3vl_4b` + Krea 2 VAE + Krea 2 LoRA stack |
| Kandinsky SR 2.0 *(optional)* | *(uses Kandinsky SR files below)* | `kandinsky_image_sr_2.0_int8_convrot.safetensors` + `ae.safetensors` |

### Kandinsky ImageSR 2.0 (Used by `H3 Image` SR toggle & Canvas Upscale)

| Role | Folder | File | Size | Source |
| --- | --- | --- | --- | --- |
| SR Transformer | `models/diffusion_models/kandinsky-sr/` | `kandinsky_image_sr_2.0_int8_convrot.safetensors` *(or `_bf16.safetensors`, 9.06 GB)* | 4.78 GB | [PedroMarinhoDev/Kandinsky-SR-ComfyUI](https://huggingface.co/PedroMarinhoDev/Kandinsky-SR-ComfyUI) |
| FLUX.1 VAE | `models/vae/` | `ae.safetensors` | 320 MB | [Comfy-Org/Lumina_Image_2.0_Repackaged](https://huggingface.co/Comfy-Org/Lumina_Image_2.0_Repackaged) *(public Apache-2.0 mirror of FLUX.1-schnell `ae.safetensors`)* |

### Canvas One-Click Upscale (SeedVR2)

| Role | Folder | Default / Reference File |
| --- | --- | --- |
| SeedVR2 DiT | `models/diffusion_models/seedvr2/` | `seedvr2_7b_sharp_int8_convrot.safetensors` |
| SeedVR2 VAE | `models/vae/seedvr2/` | `seedvr2_ema_vae_fp16.safetensors` |

### Interrogate, Modify & Expand (Local or LM Studio)

Choose **either** (or both):

1. **In-ComfyUI Local VLM (zero external apps):**
   - `models/text_encoders/qwen3.5_9b_uncensored_int8_convrot.safetensors` (loaded via `CLIPLoader` type `moss_image` + core `TextGenerate`).
2. **LM Studio Backend *(optional, higher quality)*:**
   - [LM Studio](https://lmstudio.ai/) with its local server (`http://127.0.0.1:1234`) and `lms` CLI installed (`~/.lmstudio/bin/lms`).
   - Supported GGUF + `mmproj` models selectable in the UI:
     - `minimax-h3-prompt-rewriter-qwen3.8-27b-ref2va-heretic` *(Qwen3.8 27B Heretic)*
     - `llama-joycaption-beta-one-hf-llava` *(JoyCaption Beta One Q8_0)*
   - Automatic VRAM handoff unloads ComfyUI models before inference and unloads the LM Studio model afterward.

---

## 4. Network & Server Flags

| Mode | Requirements |
| --- | --- |
| **Same-machine via custom node (`http://127.0.0.1:8188/studio/`)** | None. Same origin — no CORS flags or reverse proxy needed. |
| **LAN / Tailscale access (`http://<ip>:8188/studio/`)** | Start ComfyUI with `--listen`. For HTTPS / mobile PWA install, expose via `tailscale serve --bg --https=443 http://127.0.0.1:8188`. |
| **Vite dev server (`npm run dev`, port `5190`)** | No flags needed when using the built-in Vite proxy (`COMFY_TARGET`, default `http://127.0.0.1:8188`). If using direct mode (`VITE_COMFY_URL`), start ComfyUI with `--enable-cors-header`. |
| **Comfy-kitchen INT8 speedup *(optional)*** | Start ComfyUI with `--use-ck-attention` (and `--fast fp16_accumulation` on supported NVIDIA GPUs). |

---

## 5. Development, Testing & Packaging

### Web Frontend (`comfy-studio/`)

| Tool | Requirement |
| --- | --- |
| **Node.js & npm** | Node.js **20+** (tested with Vite 8.3.5 / TypeScript 7.0.2 / React 19.3.1 / Vitest 4.1.12) |
| **Install deps** | `npm install` |
| **Dev server** | `npm run dev` (`http://localhost:5190`) |
| **Unit tests** | `npm run test` (Vitest) |
| **Typecheck & build** | `npm run build` (`tsc -b && vite build` → `dist/`) |
| **Package ComfyUI node zip** | `npm run package` (builds `release/ComfyUI-Studio/` + zip; requires matching `version` in `package.json` and `package/pyproject.toml`) |
| **Deploy live to local ComfyUI** | Copy `dist/` → `ComfyUI/custom_nodes/ComfyUI-Studio/dist/` (takes effect on browser refresh, no ComfyUI restart needed) |
| **Python route smoke test** | `python release/ComfyUI-Studio/tests/test_routes.py` |

### Windows Desktop App (`src-tauri/`, optional)

| Tool | Requirement |
| --- | --- |
| **Rust toolchain** | Rust (MSVC target, edition 2021) + `cargo` |
| **C++ Build Tools** | Visual Studio Build Tools (Desktop development with C++) |
| **WebView2** | Microsoft Edge WebView2 Runtime (preinstalled on Windows 10/11) |
| **Build installer** | `npm run desktop` (produces `src-tauri/target/release/bundle/nsis/Comfy Studio_<version>_x64-setup.exe`; uses Tauri 2, `axum 0.8`, `tokio`, `reqwest 0.12`) |
| **Rust unit tests** | `cargo test` inside `src-tauri/` |
| **First-run private engine** | ~4.6 GB disk for pinned `uv` + ComfyUI `v0.46.3` + Python 3.12 + PyTorch `cu130`, plus ~19 GB if auto-downloading the Krea 2 starter model pack |
