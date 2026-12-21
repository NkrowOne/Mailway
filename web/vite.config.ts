import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // Con barra final (como expresión regular): «/api» a secas también
    // capturaría la vista «/api-envio» del panel y la mandaría al servidor.
    // Sin changeOrigin (la forma corta lo activa): el servidor debe ver el
    // nombre del navegador, porque las llaves de acceso comparan con él el
    // origen que firma el navegador.
    proxy: {
      '^/api/': { target: 'http://localhost:4100', changeOrigin: false },
      '^/v1/': { target: 'http://localhost:4100', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
