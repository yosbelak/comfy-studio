import { describe, expect, it } from 'vitest';
import { EXIF_DEFAULTS, exifInputs, validShutter } from '@/services/exif';

describe('camera EXIF preferences', () => {
  const cams = ['Sony A7 IV + FE 24-70mm F2.8 GM II', 'ComfyUI'];

  it('defaults send what the studio always sent', () => {
    expect(exifInputs(EXIF_DEFAULTS, cams)).toEqual({ camera: 'ComfyUI', iso: 100, shutter: '1/250', aperture: 2.8, focal_length: 35, date_time: '', artist: '', quality: 95 });
  });

  it('clamps to the node limits and falls back on bad values', () => {
    const out = exifInputs({ ...EXIF_DEFAULTS, camera: 'Leica M11', iso: 10, shutter: 'fast', aperture: 99, focalLength: 2, quality: 101, artist: '  Me ' }, cams);
    expect(out).toMatchObject({ camera: 'ComfyUI', iso: 50, shutter: '1/250', aperture: 32, focal_length: 8, quality: 100, artist: 'Me' });
    expect(exifInputs({ ...EXIF_DEFAULTS, camera: cams[0] }, cams).camera).toBe(cams[0]);
  });

  it('accepts the shutter forms the node parses', () => {
    for (const s of ['1/250', '1/8', '2', '0.5', ' 1/60 ']) expect(validShutter(s)).toBe(true);
    for (const s of ['', 'fast', '1/', '1/2/3', '2"', '1/2.5', '1/0']) expect(validShutter(s)).toBe(false);
  });
});
