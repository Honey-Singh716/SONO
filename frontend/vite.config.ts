import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  const rootDir = resolve(import.meta.dirname, '..');
  const env = loadEnv(mode, rootDir, '');
  const apiHost = process.env.API_HOST || env.API_HOST || '127.0.0.1';
  const apiPort = process.env.API_PORT || env.API_PORT || '4174';
  const frontendHost = process.env.FRONTEND_HOST || env.FRONTEND_HOST || '127.0.0.1';
  const frontendPort = Number(process.env.FRONTEND_PORT || env.FRONTEND_PORT || 5173);
  return {
    root: import.meta.dirname,
    plugins: [react()],
    build: {
      outDir: resolve(import.meta.dirname, 'dist'),
      emptyOutDir: true,
    },
    server: {
      host: frontendHost,
      port: frontendPort,
      strictPort: false,
      proxy: {
        '/api': {
          target: `http://${apiHost}:${apiPort}`,
          changeOrigin: true,
        },
      },
    },
  };
});
