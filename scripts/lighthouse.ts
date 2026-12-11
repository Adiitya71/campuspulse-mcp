/**
 * Lighthouse gate for the host page (needs the stack running: npm run dev:all).
 * Runs desktop + mobile, light + dark; fails if performance, accessibility or best practices < 95.
 * Chrome: CHROME_PATH, or the standard macOS / Linux locations.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const URL = process.env.HOST_URL ?? 'http://localhost:5173/';
const MIN = 95;
const chrome =
  process.env.CHROME_PATH ??
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('No Chrome found: set CHROME_PATH.');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-lh-'));
let failed = false;
for (const form of ['desktop', 'mobile'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    const out = path.join(tmp, `${form}-${scheme}.json`);
    const flags = `--headless=new --blink-settings=preferredColorScheme=${scheme === 'dark' ? 1 : 0}`;
    execFileSync(
      'npx',
      [
        'lighthouse',
        URL,
        ...(form === 'desktop' ? ['--preset=desktop'] : []),
        '--only-categories=performance,accessibility,best-practices',
        `--chrome-flags=${flags}`,
        '--output=json',
        `--output-path=${out}`,
        '--quiet',
      ],
      { env: { ...process.env, CHROME_PATH: chrome }, stdio: ['ignore', 'inherit', 'inherit'] },
    );
    const cats = (
      JSON.parse(fs.readFileSync(out, 'utf8')) as { categories: Record<string, { score: number }> }
    ).categories;
    const scores = Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, Math.round(v.score * 100)]));
    const ok = Object.values(scores).every((s) => s >= MIN);
    failed ||= !ok;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${form.padEnd(7)} ${scheme.padEnd(5)}`, scores);
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
