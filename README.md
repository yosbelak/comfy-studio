<div align="center">

<img src="public/icon-192.png" width="88" alt="Comfy Studio icon">

# Comfy Studio

**A prompt-first image studio for ComfyUI.** Write a prompt, stack LoRAs, press Generate. No node graph.

**ComfyUI node · Windows desktop app · Phones**

[**Download**](https://github.com/yosbelak/comfy-studio/releases/latest) · [Install](#install) · [Features](#features) · [Development](#run)

<img src="docs/screenshots/studio.webp" alt="Comfy Studio: an H3 Image render on the canvas, with its prompt in the composer underneath" width="100%">

</div>

## Features

- **Two engines:** Krea 2 (RAW and Turbo) and MiniMax H3 Image at 4 MP (with optional Krea 2 refine and Kandinsky ImageSR 2.0).
- **LoRA stack** of any length: drag to reorder, bypass, set model and CLIP strength.
- **Live previews** while it samples, with step progress, ETA and per-step timings saved with each image.
- **Canvas:** zoom, pan, A/B split compare, PNG download, SeedVR2 upscale, copy the JSON metadata.
- **Denoise:** run any image back through Krea 2 at a chosen strength, with a prompt written from the image.
- **Interrogate:** get a prompt from any picture with a local Qwen3.5 9B.
- **Expand:** turn a few words into a full cinematic Krea 2 prompt with the same local model.
- **Library:** every render in one grid, kept with its prompt and settings.
- **Preferences:** the camera EXIF (camera and lens, ISO, shutter, aperture, focal length, artist) written into the JPG copy of future renders.

<table>
  <tr>
    <td width="68%"><img src="docs/screenshots/expand.webp" alt="Expand panel turning a short seed into a full prompt"><p align="center"><sub><b>Expand</b>: a few words become one full prompt, rendered here on H3 Image</sub></p></td>
    <td width="32%"><img src="docs/screenshots/mobile.webp" alt="Comfy Studio on a phone"><p align="center"><sub><b>Phone</b>: the same studio, installable to the home screen</sub></p></td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/library.webp" alt="Library grid of H3 Image renders" width="100%"><br><sub><b>Library</b>: every render, kept with its prompt and settings. All screenshots: H3 Image, Editorial 4 MP preset.</sub></p>

## Install

Pick one. All three are the same app.

| | How |
| --- | --- |
| **ComfyUI custom node** | Download `ComfyUI-Studio-v<version>.zip` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest), unzip it into `ComfyUI/custom_nodes/`, restart ComfyUI and open `http://127.0.0.1:8188/studio/` (or **Extensions → Open Comfy Studio**). No Python dependencies. |
| **Windows desktop app** | Run `Comfy-Studio_<version>_x64-setup.exe` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest) (about 1.5 MB). It connects to your ComfyUI, can start ComfyUI from its folder, or can set up its own private engine. |
| **Phone or tablet** | With the node installed, open `/studio/` on the device and use **Add to Home Screen** (see [Home-screen app](#home-screen-app-phones-tablets-pc)). |

Full model, node, hardware, and build requirements are listed in [REQUIREMENTS.md](REQUIREMENTS.md) and [package/README.md](package/README.md#what-each-feature-needs).

## Built with

React 19 + Vite + TypeScript, Tailwind v4, Radix primitives, Zustand (persisted), dnd-kit. Desktop: Rust + Tauri 2. The studio builds ComfyUI API prompts in code using core ComfyUI nodes, with optional integrations for `ComfyUI-KandinskySR`, `ComfyUI-DSLRExif`, and LM Studio.

## Run

```bash
cd C:\ComfyUI-Easy-Install\comfy-studio
npm install
npm run dev        # http://localhost:5190
```

ComfyUI must already be running. Start it from ComfyUI-EZi as usual. `npm run build && npm run preview` serves the production build on the same port with the same proxy. `npm test` runs the graph-mutator unit tests.

## Release

The product is a ComfyUI custom node that serves the built app at `/studio/` from ComfyUI itself. End users install it from a zip and need neither Node nor a proxy. Their docs are [package/README.md](package/README.md), which ships inside the zip.

```bash
npm run package    # build + release/ComfyUI-Studio/ + release/ComfyUI-Studio-v<version>.zip
```

- `package/` holds the node shell: `__init__.py` (the `/studio` routes), `web/studio.js` (the **Extensions → Open Comfy Studio** menu entry), `pyproject.toml` (Comfy Registry metadata) and `tests/test_routes.py`.
- To bump the version, change `version` in both `package.json` and `package/pyproject.toml`. The script refuses to build if they differ. The version is shown in the app's top bar.
- To check a build: `..\python_embeded\python.exe release\ComfyUI-Studio\tests\test_routes.py`.

## Desktop app (Windows, Rust/Tauri)

`src-tauri/` is a Tauri 2 app: the same web build in a WebView2 window, about a 1.5 MB installer. Needs Rust (MSVC) and the VS C++ build tools.

```bash
npm run desktop    # web build + src-tauri/target/release/bundle/nsis/Comfy Studio_<version>_x64-setup.exe
```

- The Rust side runs a relay on `127.0.0.1:51888`. It serves the bundled page and forwards every other request, plus the `/ws` socket, to the chosen ComfyUI. Page and API share one origin, so ComfyUI's origin check and CORS never apply, and PCs without the studio node work too.
- Click the connection pill in the top bar to set the ComfyUI address (`GET/POST /__desktop/server`, saved in `%APPDATA%\local.comfystudio.desktop\server.txt`). Another PC needs ComfyUI started with `--listen`.
- **Built-in engine** (no ComfyUI install needed): on first run with nothing to connect to, the app offers to set up its own private ComfyUI. Setup downloads a pinned uv, ComfyUI `v0.46.3` (zip; an engine set up at an older tag offers the update), Python 3.12 and PyTorch cu130, plus ComfyUI's requirements, into `%LOCALAPPDATA%\local.comfystudio.desktop\engine` (about 4.6 GB; PyTorch 2.14.1 cu130 pinned; `curl.exe` and `tar.exe` come with Windows). The models folder is used as it is when it has any files; an empty folder gets the official Krea 2 starter set downloaded into it (Comfy-Org/Krea-2: turbo int8 convrot diffusion model, Qwen3-VL 4B int8 text encoder, Qwen-Image VAE, about 19 GB, resumable; `needs_models` / `download_models` in `engine.rs`). The engine runs on `127.0.0.1:8190` with `--models-directory <your models folder>` and writes to `engine\output` (the **Open outputs** button). Every node the studio sends is core ComfyUI, so no custom nodes are installed. To change the pinned versions, edit `src-tauri/src/engine.rs`. Code: `engine.rs`, routes `/__desktop/engine/*`.
- **Start ComfyUI from a folder** (same popover): pick the ComfyUI folder, or the portable / Easy-Install folder that holds it. The app finds `main.py` and its Python (`python_embeded`, `venv` or `.venv`) and offers the flags from the folder's own `.bat` launchers. From then on it starts ComfyUI hidden when it opens and stops it when it closes. If something already answers on the address (EZi, a .bat), it just connects and leaves that ComfyUI alone. It always adds `--port <the address's port> --disable-auto-launch`. The settings are in `launch.json` and the output in `comfyui.log`, both next to `server.txt`. Code: `src-tauri/src/launch.rs`.
- The port is fixed because the page's saved history and settings belong to its origin.
- `cargo test` in `src-tauri` checks which paths count as page files and which are forwarded.
- Bump `version` in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` too when releasing.

## Home-screen app (phones, tablets, PC)

`public/manifest.webmanifest` + `icon-192/512.png` make `/studio/` installable: **Share → Add to Home Screen** on iPhone, **Install app** in Chrome/Edge on a PC opened at `http://127.0.0.1:8188/studio/`. Android (and PCs on the LAN address) only install over HTTPS, so ComfyUI is served on the tailnet with:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8188   # https://<machine>.<tailnet>.ts.net/studio/
tailscale serve --https=443 off                           # undo
```

The setting survives reboots and works for any device signed in to the same Tailscale account. Open the address by typing it or from the home-screen icon. ComfyUI answers **403** to any request marked `Sec-Fetch-Site: cross-site`, which includes clicking a link to it from another site.

## CORS and proxy

**Default (recommended): no CORS needed.** Vite proxies `/prompt /queue /history /interrupt /object_info /view /upload /system_stats /free /ws` to `COMFY_TARGET` (default `http://127.0.0.1:8188`). So the browser only ever talks to `localhost:5190`.

ComfyUI also has an origin check. It rejects loopback requests whose `Origin` doesn't match `Host`, and that returns a 403 on `/prompt` and drops the WebSocket. The proxy removes the `Origin` header on both HTTP and WS requests (`vite.config.ts`), so this works without changing any ComfyUI flags.

**Direct mode (no proxy).** Set `VITE_COMFY_URL=http://127.0.0.1:8188` in `.env`. Then ComfyUI must send CORS headers:

```bash
python main.py --enable-cors-header            # allow any origin (*)
python main.py --enable-cors-header http://localhost:5190
```

In EZi, add the flag to the launch arguments. To point the proxy at another machine, set `COMFY_TARGET=http://192.168.1.20:8188` in `.env`.

## Layout

| File | Role |
| --- | --- |
| `src/types/comfy.ts` | API prompt, `/prompt` request/response, `/object_info`, every WebSocket message, binary preview frames, studio domain types |
| `src/services/comfyClient.ts` | WebSocket with backoff reconnect, typed event bus, binary previews (types 1 and 4), `/prompt` `/queue` `/history` `/interrupt` `/view` `/upload/image` `/upload/mask` `/free`. Reconciles prompts that finished while it was disconnected |
| `src/lib/workflowMutator.ts` | Pure graph operations: `insertAfter`, `insertBefore`, `rewire`, `spliceLoraChain`, `stripLoras`, `removePassthrough` (refuses to leave orphans), `detectAnchors` (works on any "Save (API)" export), `validateGraph` (missing nodes, bad output indexes, cycles) |
| `src/lib/pipelines.ts` | Profile templates plus the build pipeline: template → core params → model patches before the sampler → LoRA chain after the loader. Also has the SeedVR2 upscale graph |
| `src/lib/presets.ts` | Built-in presets for each architecture, plus default model files |
| `src/lib/text.ts` | Emphasis weighting, token estimate, ×16 dimension snapping |
| `src/store/studio.ts` | Persisted studio state (prompts, LoRAs and sampling per profile, presets, history) and runtime state (jobs, previews) |
| `src/services/generation.ts` | Seed modes, queueing, job tracking, history filing, cancel. Records each step's timing from `executing` events, and saves those timings with the image |
| `src/services/expand.ts` | **Expand** tab: a short seed becomes one Krea 2 prompt (Krea-2-Engineer rules, ~250-word cap) on the installed Qwen3.5 9B, the Interrogate model |
| `src/components/DenoisePanel.tsx` | **Denoise** tool. Pick, drop or reuse the canvas image, then run it through Krea 2 image-to-image with the Krea 2 LoRA stack. It works whatever engine is selected and needs no prompt: the image is captioned, and a studio image reuses its own prompt. |
| `src/lib/stages.ts` | Gives each node a plain-language step name (for example "Krea 2 refine · Sampling 4 steps"). The canvas shows them as a live step list, and the filmstrip hover card shows "Time per step" |
| `src/components/*` | `Studio` (shell, top bar, shortcuts), `LeftSidebar`, `Canvas`, `RightDeck`, `Filmstrip`, `InterrogatePanel`, `ExpandPanel` |

## How the graph is built

```
Loader ─▶ [distill LoRA] ─▶ LoRA 1 … LoRA N ─▶ Shift ─▶ SLG ─▶ Attention ─▶ KSampler
```

- Patches are inserted on the sampler's `model` edge. LoRAs are inserted on the loader's output edges and take over every consumer of `MODEL` and `CLIP`. Because of that, the result is the same in any order.
- Bypassed or empty LoRA slots are never emitted.
- Krea 2 and H3 Image use LLM text encoders, so their LoRAs load as `LoraLoaderModelOnly`.
- **Krea 2 Turbo** uses `ConditioningZeroOut` as the negative at cfg 1, and can inject a distill LoRA first. **RAW** encodes a real negative.
- **H3 Image** (replaced MOSS-Image on 2026-11-12) uses `CLIPLoader(type minimax)` with the Qwen3-VL 32B H3 encoder, the H3 image VAE, and `MiniMaxH3ImageConditioning`. That node takes the prompt and size (steps of 32) and outputs the positive conditioning and the latent. `RepeatLatentBatch` handles batches, the negative is `ConditioningZeroOut`, and the default is 6 steps, cfg 1, `sa_solver` / `sgm_uniform` at 2048×2048 (the model is tuned for about 4 MP).
- **Krea 2 image to image** (Krea 2 sidebar → Image to image). It adds `i2i_load` (LoadImage, `file [type]`) → `i2i_scale` (ImageScale, lanczos/center, to the Dimensions) → `i2i_enc` (VAEEncode) and replaces the empty latent with `RepeatLatentBatch` (amount = batch). The sampler runs at the chosen denoise with the Krea 2 model, LoRA stack and turbo LoRA. Picking a picture (upload to `input/studio_img2img`, or the canvas image) sets Dimensions to its aspect at the target size. *Auto caption* runs `captionFor()` at Generate: the Interrogate tab's model, cached per model + image. The caption goes before the typed prompt. Files are named `K2-I2I`.
- **Krea 2 refine for H3** (sidebar toggle, the studio version of the `H3 Image + Krea2 - … Auto Prompting + Depth.json` workflow). `refineScale` (default ×1) adds an `ImageScale` (lanczos) node, `k2_scale`, before the Krea 2 encode. The H3 `decode` output is encoded with the Krea 2 VAE (`k2_latent = VAEEncode`) and run through the full Krea 2 graph, its nodes prefixed `k2_`: the Krea 2 engine's model, encoder and VAE, the LoRA stack (moved off H3), Krea 2's turbo LoRA if set, and comfy-kitchen attention. Default denoise 0.5, 4 steps, euler / simple, cfg 1. Only `k2_save` writes files (`…/H3-K2`). Not included from the workflow: depth ControlNet, face detailer, auto-captioning.
- `ModelAttentionBackend → comfy kitchen attention` is optional. It took about 20 % off render time on the RTX 3090.


## Shortcuts

| Key | Action |
| --- | --- |
| Ctrl+Enter | Generate |
| Esc | Cancel (interrupts the running job, drops the studio's queued jobs) |
| Ctrl+↑ / Ctrl+↓ in a prompt | Weight the selection or word: `(word:1.1)` |
| ← / → | Step through the filmstrip |
| Alt+click a thumbnail | Pin it as B for the A/B split |
| Wheel / drag / double-click on the canvas | Zoom / pan / toggle fit and 1:1 |
