import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Builds ONE view (VIEW env var) into a single self-contained HTML file:
 * all JS and CSS inlined, no external URLs. scripts/build-ui.ts runs this per view.
 */
const view = process.env.VIEW ?? 'events';

/**
 * Size: zod attaches a JSON-Schema converter to every schema (classic/schemas.js), which pulls
 * ~6 KB gzipped into each view although a view never converts a schema to JSON Schema (it only
 * validates protocol messages; it registers no app tools). In the view bundles only, those two
 * imports are replaced by a stub that throws if it is ever called. Covered by test:ui (every view
 * renders and its actions work) and by the bundle budget check in scripts/build-ui.ts.
 */
const STUB = '\0campuspulse:zod-no-json-schema';
const noJsonSchema: Plugin = {
  name: 'campuspulse-zod-no-json-schema',
  enforce: 'pre',
  resolveId(source, importer) {
    if (
      importer &&
      /[\\/]zod[\\/]v4[\\/]classic[\\/]schemas\.js$/.test(importer) &&
      /\/(to-json-schema|json-schema-processors)\.js$/.test(source)
    )
      return STUB;
    return null;
  },
  load(id) {
    if (id !== STUB) return null;
    // Export every processor name schemas.js uses, so the stub is complete (no missing-export warnings).
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../node_modules/zod/v4/classic/schemas.js'),
      'utf8',
    );
    const names = new Set([...src.matchAll(/processors\.(\w+)/g)].map((m) => m[1]!));
    names.delete('aggregateChecks');
    return [
      "const off = () => { throw new Error('JSON Schema conversion is not included in CampusPulse view bundles'); };",
      'export const createToJSONSchemaMethod = () => off;',
      'export const createStandardJSONSchemaMethod = () => off;',
      'export const aggregateChecks = () => ({});',
      ...[...names].map((n) => `export const ${n} = off;`),
    ].join('\n');
  },
};
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src', view),
  plugins: [noJsonSchema, viteSingleFile({ removeViteModuleLoader: true })],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist', view),
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    reportCompressedSize: false,
  },
  logLevel: 'warn',
});
