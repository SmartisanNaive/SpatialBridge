import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { resolve } from 'node:path';

// The existing Vite build produces the renderer. FastAPI serves it on the same
// local origin as uploads, tiles, workers, WASM and downloads.
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/main',
      rollupOptions: { input: resolve(__dirname, 'electron/main.ts') },
    },
  },
});
