import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    preserveSymlinks: true,
  },
  optimizeDeps: {
    // @sharing/shared is a linked workspace package whose built `dist` changes often.
    // Exclude it from dependency pre-bundling so the dev server always serves the
    // current exports instead of a stale `node_modules/.vite/deps` cache.
    exclude: ['@sharing/shared'],
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/ws': {
        target: 'http://127.0.0.1:3001',
        ws: true,
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
