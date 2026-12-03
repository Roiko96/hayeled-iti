import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2020' },
  server: { proxy: { '/api': { target: 'http://localhost:8787', ws: true } } },
});
