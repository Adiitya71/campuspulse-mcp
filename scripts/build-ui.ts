/**
 * Builds the three MCP App views into ui/dist/{events,schedule,dashboard}.html.
 * Each view is a separate Vite build because single-file output needs one entry per build.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { build } from 'vite';

/** Budget per view (gzipped): the ext-apps SDK alone is ~48 KB of it, so the build fails above this. */
const BUDGET_GZ = 60_000;
let over = false;

const VIEWS = ['events', 'schedule', 'dashboard'] as const;
const dist = path.resolve('ui/dist');
fs.mkdirSync(dist, { recursive: true });

for (const view of VIEWS) {
  process.env.VIEW = view;
  await build({ configFile: path.resolve('ui/vite.config.ts') });
  const out = path.join(dist, view, 'index.html');
  fs.renameSync(out, path.join(dist, `${view}.html`));
  fs.rmSync(path.join(dist, view), { recursive: true, force: true });
  const html = fs.readFileSync(path.join(dist, `${view}.html`));
  const gz = zlib.gzipSync(html, { level: 9 }).length;
  const ok = gz <= BUDGET_GZ;
  over ||= !ok;
  console.log(
    `ui/dist/${view}.html  ${(html.length / 1024).toFixed(1)} KiB, ${(gz / 1000).toFixed(1)} kB gzipped ${ok ? '(within' : '(OVER'} the ${BUDGET_GZ / 1000} kB budget)`,
  );
}
if (over) {
  console.error('A view is over its size budget.');
  process.exit(1);
}
