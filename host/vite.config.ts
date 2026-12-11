import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Bundles the host's browser code (host/src/bridge/web.ts) to host/public/app.js, and its CSS
 * (design tokens + fonts + app styles) to host/public/styles.css with the fonts in host/public/assets/. */
/** Self-hosted variable fonts (Latin subset). Library mode would inline them as base64, so emit them as files. */
const FONTS = [
  '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
];
const emitFonts: Plugin = {
  name: 'campuspulse-fonts',
  generateBundle() {
    for (const f of FONTS)
      this.emitFile({
        type: 'asset',
        fileName: `assets/${path.basename(f)}`,
        source: fs.readFileSync(path.resolve(import.meta.dirname, '..', 'node_modules', f)),
      });
  },
};

export default defineConfig({
  plugins: [emitFonts],
  publicDir: false,
  base: '/',
  logLevel: 'warn',
  build: {
    outDir: path.resolve(import.meta.dirname, 'public'),
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: true,
    reportCompressedSize: false,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // styles.css keeps its name: index.html links it and the server stamps ?v=build.
        assetFileNames: (a) => (a.names?.[0]?.endsWith('.css') ? 'styles.css' : 'assets/[name][extname]'),
      },
    },
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/bridge/web.ts'),
      formats: ['es'],
      fileName: () => 'app.js',
    },
  },
});
