import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig(({ mode }) => {
  const { PORT = '4000', WEB_ORIGIN = 'http://localhost:5173' } = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    build: { outDir: 'dist-web', rollupOptions: { input: [resolve('index.html'), resolve('page.html')] } },
    server: {
      strictPort: true,
      port: Number(new URL(WEB_ORIGIN).port) || 5173,
      proxy: { '/api': 'http://localhost:' + PORT },
    },
  };
});
