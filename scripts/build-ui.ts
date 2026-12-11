/**
 * Builds the three MCP App views into ui/dist/{events,schedule,dashboard}.html.
 * Each view is a separate Vite build because single-file output needs one entry per build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

const VIEWS = ['events', 'schedule', 'dashboard'] as const;
const dist = path.resolve('ui/dist');
fs.mkdirSync(dist, { recursive: true });

for (const view of VIEWS) {
  process.env.VIEW = view;
  await build({ configFile: path.resolve('ui/vite.config.ts') });
  const out = path.join(dist, view, 'index.html');
  fs.renameSync(out, path.join(dist, `${view}.html`));
  fs.rmSync(path.join(dist, view), { recursive: true, force: true });
  const size = fs.statSync(path.join(dist, `${view}.html`)).size;
  console.log(`ui/dist/${view}.html  ${(size / 1024).toFixed(1)} KiB`);
}
