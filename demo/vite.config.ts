import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, '../src/renderer'),
      '@': resolve(__dirname, '../src/renderer'),
    },
  },
  server: {
    port: 5190,
    strictPort: true,
    fs: { allow: [resolve(__dirname, '..')] },
  },
  build: {
    outDir: resolve(__dirname, '../demo-dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
    },
  },
});
