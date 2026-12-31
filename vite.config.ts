import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// Every ComfyUI route the studio uses is proxied, so the browser only ever talks to the
// Vite origin and no CORS header is needed on ComfyUI. ComfyUI's origin-check middleware
// rejects loopback requests whose Origin differs from Host, so the Origin header is
// stripped on the way through (HTTP and WebSocket). /__desktop answers 404 there, as in any browser:
// without it Vite would send index.html and the page would take itself for the desktop app.
const COMFY_ROUTES = ['/prompt', '/queue', '/history', '/interrupt', '/object_info', '/view', '/upload', '/system_stats', '/free', '/ws', '/studio/thumb', '/studio/llm', '/studio/refmods', '/studio/refmod', '/studio/outputs', '/refmods', '/__desktop'];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.COMFY_TARGET || 'http://127.0.0.1:8188';
  const proxy = Object.fromEntries(
    COMFY_ROUTES.map((route) => [
      route,
      {
        target,
        changeOrigin: true,
        ws: route === '/ws',
        configure: (p: any) => {
          p.on('proxyReq', (req: any) => req.removeHeader('origin'));
          p.on('proxyReqWs', (req: any) => req.removeHeader('origin'));
        },
      },
    ]),
  );
  return {
    // relative asset URLs so the same build works at / (dev) and at ComfyUI's /studio/
    base: './',
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
    server: { port: 5190, strictPort: true, proxy },
    preview: { port: 5190, proxy },
  };
});
