import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_TARGET = process.env.TWIGGY_API ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In production the Express server serves this build, so the app always talks to a
    // same-origin API. The dev proxy reproduces that, which keeps SSE and cookies simple.
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/genie': { target: API_TARGET, changeOrigin: true },
      '/mcp': { target: API_TARGET, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
