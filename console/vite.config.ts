// The console's web app. `npm run build` writes ../dist/console, which the daedala package ships, so `daedala console`
// needs no build step. `npm run dev` serves it on 127.0.0.1:5173 against a console on 127.0.0.1:4430.
import { defineConfig } from 'vitest/config';

const console = 'http://127.0.0.1:4430';
export default defineConfig({
  base: '/',
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: '../dist/console',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1200,
    reportCompressedSize: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // the console checks Origin: the dev server speaks for it
    proxy: { '/api': { target: console, headers: { origin: console } }, '/login': { target: console } },
  },
  test: { environment: 'happy-dom', include: ['src/**/*.test.{ts,tsx}'], css: false },
});
