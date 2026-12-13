// The page's build: `npx vite build web` (from the example's folder) writes web/dist, a static site the Daedala console
// serves at /view/<example>/ (or any static server: paths are relative). `npx vite web` runs it with live reload.
// The bake writes the data into web/public/data/, which the build copies into dist/data/.
import { defineConfig } from 'vite';
import { daedala } from 'daedala/vite';

export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  base: './',
  plugins: [daedala()],
  resolve: { dedupe: ['three'] },
  server: { host: '127.0.0.1', port: 4445, strictPort: true },
  preview: { host: '127.0.0.1', port: 4445, strictPort: true },
  build: { target: 'esnext', outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
});
