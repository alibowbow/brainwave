import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// A bare full-viewport stage for one immersive world, entered through the real
// slot. Used by the load measurement and the poster generator; the app, its
// routing and the PWA are untouched. Build output goes to WORLD_STAGE_OUT.
export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  base: '/',
  plugins: [react()],
  build: {
    outDir: process.env.WORLD_STAGE_OUT || fileURLToPath(new URL('./.build', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: fileURLToPath(new URL('./index.html', import.meta.url)) },
  },
  preview: { host: '127.0.0.1', port: Number(process.env.WORLD_STAGE_PORT || 4336), strictPort: true },
});
