/**
 * Preferences for the camera-EXIF JPG that ComfyUI-DSLRExif saves instead of the PNG.
 * Applies to renders queued from now on; files already saved keep their EXIF.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { browserStorage } from '@/store/studio';

export interface ExifPrefs {
  /** off = plain PNG without camera EXIF */
  enabled: boolean;
  /** a preset from the node's camera list ("ComfyUI" = no real camera) */
  camera: string;
  iso: number;
  shutter: string;
  aperture: number;
  focalLength: number;
  artist: string;
  quality: number;
}

// the values the studio always sent before Preferences existed
export const EXIF_DEFAULTS: ExifPrefs = { enabled: true, camera: 'ComfyUI', iso: 100, shutter: '1/250', aperture: 2.8, focalLength: 35, artist: '', quality: 95 };

export const useExif = create<ExifPrefs>()(persist(() => EXIF_DEFAULTS, { name: 'comfy-studio-exif', storage: browserStorage }));

/** The node feeds shutter to Python's Fraction(): "1/250" or a plain number of seconds ("2", "0.5"). */
export const validShutter = (s: string) => /^\s*(\d+\/[1-9]\d*|\d+(\.\d+)?)\s*$/.test(s);

/** SaveImageDSLRExif inputs (besides images and filename_prefix); a camera the server lacks falls back to "ComfyUI". */
export function exifInputs(p: ExifPrefs, cameras: string[]) {
  return {
    camera: cameras.includes(p.camera) ? p.camera : 'ComfyUI',
    iso: Math.round(Math.min(102400, Math.max(50, p.iso))),
    shutter: validShutter(p.shutter) ? p.shutter.trim() : EXIF_DEFAULTS.shutter,
    aperture: Math.min(32, Math.max(0.95, p.aperture)),
    focal_length: Math.min(800, Math.max(8, p.focalLength)),
    date_time: '',
    artist: p.artist.trim(),
    quality: Math.round(Math.min(100, Math.max(50, p.quality))),
  };
}
