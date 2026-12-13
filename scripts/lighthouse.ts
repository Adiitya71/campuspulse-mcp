/**
 * Lighthouse gate for the host page (needs the stack running: npm run dev:all).
 * Runs desktop + mobile, light + dark; fails if performance, accessibility or best practices < 95.
 * Chrome: CHROME_PATH, or the standard macOS / Linux locations.
 * Dark mode: Chrome has no flag Lighthouse honours, so each run uses a fresh profile whose localStorage already
 * holds the app's own theme choice (cp-theme), and Lighthouse is told not to reset storage. The profile is
 * checked to apply the scheme before each run (checked by eye once: Lighthouse's screenshot is dark).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const URL = process.env.HOST_URL ?? 'http://localhost:5173/app/chat';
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
// The app (opened in demo mode, so the audit does not stop at the login redirect) and the login page.
const TARGETS = [
  { name: 'app  ', url: URL, schemes: ['light', 'dark'] as const },
  { name: 'login', url: new globalThis.URL('/login', URL).href, schemes: ['light'] as const },
];
for (const form of ['desktop', 'mobile'] as const) {
  for (const target of TARGETS) {
    for (const scheme of target.schemes) {
      const out = path.join(tmp, `${form}-${scheme}.json`);
      const profile = path.join(tmp, `profile-${form}-${scheme}`);
      const ctx = await chromium.launchPersistentContext(profile, { executablePath: chrome, headless: true });
      const page = await ctx.newPage();
      await page.goto(new globalThis.URL('/login', URL).href); // stable page (no redirect) to seed storage
      await page.evaluate((t) => {
        localStorage.setItem('cp-theme', t);
        localStorage.setItem('cp-demo', '1');
      }, scheme);
      await page.goto(target.url);
      const seen =
        target.name === 'app  ' ? await page.evaluate(() => document.documentElement.dataset.scheme) : scheme;
      await ctx.close();
      if (seen !== scheme) throw new Error(`profile did not apply ${scheme} (data-scheme=${seen})`);
      const flags = `--headless=new --user-data-dir=${profile}`;
      execFileSync(
        'npx',
        [
          'lighthouse',
          target.url,
          ...(form === 'desktop' ? ['--preset=desktop'] : []),
          '--only-categories=performance,accessibility,best-practices',
          `--chrome-flags=${flags}`,
          '--disable-storage-reset',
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
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${target.name} ${form.padEnd(7)} ${scheme.padEnd(5)}`, scores);
    }
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
