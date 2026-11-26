import type { ImgHTMLAttributes } from 'react';
import { comfy } from '@/services/comfyClient';
import type { ImageRef } from '@/types/comfy';

/**
 * Thumbnail via the studio node's cached /studio/thumb (shrunk once, then served from disk). A server
 * without the node (another ComfyUI, the desktop app's built-in engine) answers 404, and the image
 * falls back to ComfyUI's own /view preview.
 */
export function Thumb({ image, size, ...img }: { image: ImageRef; size: number } & ImgHTMLAttributes<HTMLImageElement>) {
  return (
    <img
      {...img}
      src={comfy.thumbUrl(image, size)}
      decoding="async"
      onError={(e) => {
        const el = e.currentTarget;
        if (!el.dataset.fallback) {
          el.dataset.fallback = '1';
          el.src = comfy.viewUrl(image, { preview: 'webp', quality: 70 });
        }
      }}
    />
  );
}
