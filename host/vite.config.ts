import path from 'node:path';
import { defineConfig } from 'vite';

/** Bundles the host's browser code (host/src/bridge/web.ts) to host/public/app.js. */
export default defineConfig({
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: path.resolve(import.meta.dirname, 'public'),
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: true,
    reportCompressedSize: false,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/bridge/web.ts'),
      formats: ['es'],
      fileName: () => 'app.js',
    },
  },
});
