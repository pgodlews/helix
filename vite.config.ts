import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  base: './',
  // public/data holds several hundred MB of tiles (a symlink in development). They are
  // deployed on their own, next to the built page or at VITE_DATA_URL, not copied into dist.
  publicDir: command === 'build' ? false : 'public',
  server: { port: 5183, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
}));
