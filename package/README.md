# Comfy Studio for ComfyUI

A creator-studio web UI that runs inside your ComfyUI server. You write a prompt, stack LoRAs and press Generate, with no node graph to edit. It opens at `http://127.0.0.1:8188/studio/`.

- **Engines:** Krea 2 (RAW and Turbo) and MiniMax H3 Image (4 MP, sa_solver / sgm_uniform) with optional Krea 2 refine and Kandinsky ImageSR 2.0.
- **LoRA stack** of any length: drag to reorder, bypass, and strengths from -2 to 2.
- **Live previews** while sampling, plus step progress, ETA and the active node.
- **Canvas:** zoom, pan and A/B split compare. One-click download, SeedVR2 upscale and JSON metadata copy.
- **Interrogate tab:** pick or paste an image and get a prompt for it from a local Qwen3.5 9B model or LM Studio VLM (Qwen3.8 27B, JoyCaption Beta One).
- **Expand tab:** turn a short idea into a full Krea 2, H3 or H3 multi-reference prompt with the same local or LM Studio model.
- **Denoise:** run any image back through Krea 2 at a chosen strength. Choose or drop images or a whole folder, or paste images (Ctrl+V), pick Light, Medium or Strong, set the largest size, and press Denoise. Kandinsky can double each result.
- **Preferences tab** (inside Settings on phones): camera EXIF for future renders, which are then saved as JPG instead of PNG. Needs the ComfyUI-DSLRExif node.

## Install

1. Unzip `ComfyUI-Studio-vX.Y.Z.zip` into `ComfyUI/custom_nodes/`. You should end up with `custom_nodes/ComfyUI-Studio/__init__.py`.
2. Restart ComfyUI.
3. Open **Extensions → Open Comfy Studio** in the ComfyUI menu, or go to `http://127.0.0.1:8188/studio/`.

It has no Python dependencies, no build step and no extra port. The studio talks to the same server that serves it, so CORS flags and proxies aren't needed.

To update, delete the old `ComfyUI-Studio` folder, unzip the new release, and restart. Your presets and history are stored in the browser, so they carry over.

## What each feature needs

The studio reads your installed models from ComfyUI and lists only what it finds.

| Feature | Needs |
| --- | --- |
| Krea 2 | A Krea 2 diffusion model, the Qwen3-VL 4B text encoder (type `krea2`) and a Krea 2 / Qwen-Image VAE |
| H3 Image | The MiniMax H3 Image diffusion model, the Qwen3-VL 32B H3 text encoder (type `minimax`), the H3 image VAE, and ComfyUI's core `MiniMaxH3ImageConditioning` node (ComfyUI 0.45 or newer) |
| Kandinsky ImageSR 2.0 *(H3 & Canvas Upscale)* | `ComfyUI-KandinskySR` custom node, `kandinsky_image_sr_2.0_int8_convrot.safetensors` (or `_bf16`) in `diffusion_models/kandinsky-sr/`, and FLUX.1 `ae.safetensors` in `vae/` |
| Interrogate, Expand | A Qwen3.5 9B text encoder (e.g. `qwen3.5_9b_uncensored_int8_convrot`) in `models/text_encoders` + core `TextGenerate`, or LM Studio (`127.0.0.1:1234` + `lms` CLI) |
| Upscale | ComfyUI's core SeedVR2 nodes, a SeedVR2 model in `diffusion_models` and its VAE in `vae` |
| Camera EXIF JPG *(Preferences)* | `ComfyUI-DSLRExif` custom node (`SaveImageDSLRExif`) |
| Kitchen attention toggle | ComfyUI's `ModelAttentionBackend` node with comfy-kitchen (NVIDIA or AMD GPUs) |

The built-in "Fast drafts · 4-step LoRA" preset names a specific LoRA file. If you don't have it, choose your own in the picker.

## Shortcuts

| Key | Action |
| --- | --- |
| Ctrl+Enter / Esc | Generate / cancel |
| Ctrl+↑ / Ctrl+↓ in a prompt | Weight the selection: `(word:1.1)` |
| ← / → | Step through the filmstrip |
| Alt+click a thumbnail | Pin it as B for the A/B compare |
| Ctrl+V on the Interrogate tab | Caption a pasted image |

Images are saved to `output/studio/<date>/`. Uploads for interrogation go to `input/studio_interrogate/`.

## Check the install

`python custom_nodes/ComfyUI-Studio/tests/test_routes.py` checks the `/studio/` routes without starting ComfyUI. Use ComfyUI's own Python.
