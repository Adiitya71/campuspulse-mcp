import path from 'node:path';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Builds ONE view (VIEW env var) into a single self-contained HTML file:
 * all JS and CSS inlined, no external URLs. scripts/build-ui.ts runs this per view.
 */
const view = process.env.VIEW ?? 'events';
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src', view),
  plugins: [viteSingleFile({ removeViteModuleLoader: true })],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist', view),
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    reportCompressedSize: false,
  },
  logLevel: 'warn',
});
