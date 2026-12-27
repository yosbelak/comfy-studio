"""Save an image as JPEG with EXIF that looks like it came off a DSLR/mirrorless body."""
import json
import os
import random
import re
from datetime import datetime
from fractions import Fraction

import numpy as np
from PIL import Image, ExifTags
from PIL.TiffImagePlugin import IFDRational

# body make, body model, firmware string, lens make, lens model, lens spec (min/max focal, min/max f-number)
PRESETS = {
    "Canon EOS R5 + RF24-70mm F2.8 L": ("Canon", "Canon EOS R5", "Firmware Version 2.0.0", "Canon", "RF24-70mm F2.8 L IS USM", (24, 70, 2.8, 2.8)),
    "Canon EOS 5D Mark IV + EF50mm f/1.4": ("Canon", "Canon EOS 5D Mark IV", "Firmware Version 1.3.3", "Canon", "EF50mm f/1.4 USM", (50, 50, 1.4, 1.4)),
    "Sony A7 IV + FE 24-70mm F2.8 GM II": ("SONY", "ILCE-7M4", "ILCE-7M4 v3.01", "SONY", "FE 24-70mm F2.8 GM II", (24, 70, 2.8, 2.8)),
    "Sony A7R V + FE 85mm F1.4 GM": ("SONY", "ILCE-7RM5", "ILCE-7RM5 v2.00", "SONY", "FE 85mm F1.4 GM", (85, 85, 1.4, 1.4)),
    "Nikon Z 8 + NIKKOR Z 24-70mm f/2.8 S": ("NIKON CORPORATION", "NIKON Z 8", "Ver.02.00", "NIKON", "NIKKOR Z 24-70mm f/2.8 S", (24, 70, 2.8, 2.8)),
    "Nikon D850 + AF-S 35mm f/1.8G ED": ("NIKON CORPORATION", "NIKON D850", "Ver.1.20", "NIKON", "AF-S NIKKOR 35mm f/1.8G ED", (35, 35, 1.8, 1.8)),
    "Fujifilm X-T5 + XF33mm F1.4": ("FUJIFILM", "X-T5", "Digital Camera X-T5 Ver2.00", "FUJIFILM", "XF33mmF1.4 R LM WR", (33, 33, 1.4, 1.4)),
    "ComfyUI": ("ComfyUI", "ComfyUI", "ComfyUI", "", "", None),
}


def _rat(x):
    f = Fraction(str(x)).limit_denominator(10000)
    return IFDRational(f.numerator, f.denominator)


def build_exif(preset, width, height, iso, shutter, aperture, focal_length, when, artist="", serial=""):
    make, model, firmware, lens_make, lens_model, spec = PRESETS[preset]
    stamp = when.strftime("%Y:%m:%d %H:%M:%S")
    z = when.astimezone().strftime("%z")
    tz = f"{z[:3]}:{z[3:]}"  # OffsetTime fields
    exif = Image.Exif()
    exif[0x010F] = make
    exif[0x0110] = model
    exif[0x0112] = 1  # orientation: normal
    exif[0x011A] = _rat(72)
    exif[0x011B] = _rat(72)
    exif[0x0128] = 2  # inches
    exif[0x0131] = firmware
    exif[0x0132] = stamp
    if artist:
        exif[0x013B] = artist
    e = exif.get_ifd(ExifTags.IFD.Exif)
    e.update({
        0x829A: _rat(shutter),          # ExposureTime, accepts "1/250" or "0.5"
        0x829D: _rat(aperture),         # FNumber
        0x8822: 1,                      # ExposureProgram: manual
        0x8827: int(iso),               # ISO
        0x8830: 2,                      # SensitivityType: REI
        0x9000: b"0232",
        0x9003: stamp,
        0x9004: stamp,
        0x9010: tz,
        0x9011: tz,
        0x9291: f"{when.microsecond // 10000:02d}",
        0x9204: _rat(0),                # exposure bias
        0x9207: 5,                      # metering: multi-segment
        0x9209: 16,                     # flash did not fire
        0x920A: _rat(focal_length),
        0xA001: 1,                      # sRGB
        0xA002: int(width),
        0xA003: int(height),
        0xA402: 1,                      # exposure mode: manual
        0xA403: 0,                      # auto white balance
        0xA406: 0,                      # scene: standard
        0xA431: serial or str(random.randint(10**11, 10**12 - 1)),
    })
    if lens_model:
        e.update({0xA432: tuple(_rat(v) for v in spec), 0xA433: lens_make, 0xA434: lens_model})
    return exif


def parse_settings(text, iso, shutter, aperture, focal_length):
    """Override the widget values with whatever the LLM's JSON answer provides; keep widgets for missing or unreadable keys."""
    m = re.search(r"\{[\s\S]*\}", text or "")
    try:
        d = json.loads(m.group()) if m else {}
    except json.JSONDecodeError:
        print("[DSLR EXIF] LLM answer is not valid JSON, using the widget values")
        d = {}
    num = lambda k: re.search(r"\d+(?:\.\d+)?", str(d.get(k, "")))
    if num("iso"):
        iso = int(float(num("iso").group()))
    if m := re.search(r"\d+(?:\.\d+)?(?:/\d+)?", str(d.get("shutter", ""))):
        shutter = m.group()
    if num("aperture"):
        aperture = float(num("aperture").group())
    if num("focal_length"):
        focal_length = float(num("focal_length").group())
    return iso, shutter, aperture, focal_length


class SaveImageDSLRExif:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "images": ("IMAGE",),
            "camera": (list(PRESETS),),
            "iso": ("INT", {"default": 100, "min": 50, "max": 102400}),
            "shutter": ("STRING", {"default": "1/250"}),
            "aperture": ("FLOAT", {"default": 2.8, "min": 0.95, "max": 32.0, "step": 0.1}),
            "focal_length": ("FLOAT", {"default": 35.0, "min": 8.0, "max": 800.0, "step": 1.0}),
            "date_time": ("STRING", {"default": "", "tooltip": "YYYY-MM-DD HH:MM:SS, empty = now"}),
            "artist": ("STRING", {"default": ""}),
            "quality": ("INT", {"default": 95, "min": 50, "max": 100}),
            "filename_prefix": ("STRING", {"default": "DSC"}),
        }, "optional": {
            "settings_json": ("STRING", {"forceInput": True, "tooltip": "LLM answer with iso, shutter, aperture, focal_length; overrides those widgets"}),
        }, "hidden": {
            "prompt": "PROMPT",
            "extra_pnginfo": "EXTRA_PNGINFO",
        }}

    RETURN_TYPES = ()
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = "image"

    def save(self, images, camera, iso, shutter, aperture, focal_length, date_time, artist, quality, filename_prefix, settings_json=None, prompt=None, extra_pnginfo=None):
        import folder_paths
        if settings_json is not None:
            iso, shutter, aperture, focal_length = parse_settings(settings_json, iso, shutter, aperture, focal_length)
            print(f"[DSLR EXIF] LLM settings: ISO {iso}, {shutter} s, f/{aperture}, {focal_length} mm")
        when = datetime.fromisoformat(date_time.strip()) if date_time.strip() else datetime.now()
        h, w = images.shape[1], images.shape[2]
        out_dir, name, counter, subfolder, _ = folder_paths.get_save_image_path(
            filename_prefix, folder_paths.get_output_directory(), w, h)
        comment_bytes = None
        meta_payload = {}
        if prompt is not None:
            meta_payload["prompt"] = prompt
        if isinstance(extra_pnginfo, dict) and extra_pnginfo.get("workflow") is not None:
            meta_payload["workflow"] = extra_pnginfo["workflow"]
        if meta_payload:
            encoded = json.dumps(meta_payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            if len(encoded) <= 65000:
                comment_bytes = encoded
            elif prompt is not None:
                encoded_prompt = json.dumps({"prompt": prompt}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
                if len(encoded_prompt) <= 65000:
                    comment_bytes = encoded_prompt
        results = []
        for i, img in enumerate(images):
            pil = Image.fromarray(np.clip(img.cpu().numpy() * 255.0, 0, 255).astype(np.uint8)).convert("RGB")
            exif = build_exif(camera, pil.width, pil.height, iso, shutter, aperture, focal_length, when, artist)
            fname = f"{name}_{counter:05}.JPG"
            save_kwargs = {"quality": quality, "exif": exif, "subsampling": 0 if quality >= 90 else 2}
            if comment_bytes is not None:
                save_kwargs["comment"] = comment_bytes
            pil.save(os.path.join(out_dir, fname), "JPEG", **save_kwargs)
            results.append({"filename": fname, "subfolder": subfolder, "type": "output"})
            counter += 1
        return {"ui": {"images": results}}


NODE_CLASS_MAPPINGS = {"SaveImageDSLRExif": SaveImageDSLRExif}
NODE_DISPLAY_NAME_MAPPINGS = {"SaveImageDSLRExif": "Save Image (DSLR EXIF)"}
