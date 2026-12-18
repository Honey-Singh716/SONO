import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  const rootDir = resolve(import.meta.dirname, '..');
  const env = loadEnv(mode, rootDir, '');
  const apiHost = env.API_HOST || process.env.API_HOST || '127.0.0.1';
  const apiPort = env.API_PORT || process.env.API_PORT || '4174';
  return {
    root: import.meta.dirname,
    plugins: [react()],
    build: {
      outDir: resolve(import.meta.dirname, 'dist'),
      emptyOutDir: true,
    },
    server: {
      port: Number(env.FRONTEND_PORT || 5173),
      proxy: {
        '/api': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true,
        },
      },
    },
  };
});
