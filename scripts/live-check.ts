/**
 * Live check against an ALREADY RUNNING stack (npm run demo): logs in through the real pages as student,
 * organizer and admin, drives the chat, and asserts both ui:// views render with no start-timeout error.
 * Usage: PLAYWRIGHT_BROWSERS_PATH=0 npx tsx scripts/live-check.ts
 */
import fs from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { totpAt } from '../server/src/accounts/totp.js';

const base = 'http://127.0.0.1:5173';
type U = { name: string; email: string; role: string; password: string };
const users = JSON.parse(fs.readFileSync('.keys.local.json', 'utf8')) as U[];
const by = (r: string, n = 0) => users.filter((u) => u.role === r)[n]!;
let bad = 0;
const ok = (n: string, pass: boolean, d = '') => {
  if (!pass) bad++;
  console.log(`${pass ? '✔' : '✘'} ${n}${d ? ' - ' + d : ''}`);
};

async function login(p: Page, u: U) {
  await p.goto(`${base}/login`);
  await p.fill('#email', u.email);
  await p.fill('#password', u.password);
  await p.click('button[type=submit]');
  if (u.role === 'admin') {
    await p.waitForSelector('.qr, #code');
    if (await p.$('.qr')) {
      const secret = (await p.textContent('.auth-card code'))!.trim();
      await p.fill('#code', totpAt(secret, Math.floor(Date.now() / 1000)));
      await p.click('button[type=submit]');
      await p.waitForSelector('.backup-codes li');
      await p.click('text=I saved them');
    }
    await p.waitForSelector('.pg-admin .pg-main');
  } else await p.waitForSelector('.pg-portal .pg-main');
}
async function ask(p: Page, text: string) {
  const n = await p.$$eval('.msg.assistant', (l) => l.length);
  await p.fill('#input', text);
  await p.press('#input', 'Enter');
  await p.waitForFunction(
    (c) => {
      const l = document.querySelectorAll('.msg.assistant');
      return l.length > c && !l[l.length - 1]!.hasAttribute('aria-busy');
    },
    n,
    { timeout: 30_000 },
  );
}
/** Visible text of the page and every view frame (page source also holds the boot-guard message, so not that). */
async function visibleText(p: Page) {
  const parts: string[] = [];
  for (const f of p.frames())
    parts.push(await f.evaluate(() => document.body?.innerText ?? '').catch(() => ''));
  return parts.join('\n');
}
async function viewHas(p: Page, sel: string) {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    for (const f of p.frames().filter((x) => x.parentFrame()?.url().includes('/sandbox.html')))
      if (await f.$(sel).catch(() => null)) return true;
    await p.waitForTimeout(200);
  }
  return false;
}

const browser = await chromium.launch();
const errs: string[] = [];
try {
  for (const role of ['student', 'organizer'] as const) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(`${role}: ${e.message}`));
    await login(p, by(role));
    ok(`${role}: login`, true);
    await p.goto(`${base}/app/browse`);
    await p.waitForSelector('.event-grid .event-card, .event-grid [class*=card]', { timeout: 15_000 });
    ok(`${role}: browse events`, true);
    await p.goto(`${base}/app/chat`);
    await p.waitForSelector('.welcome-title', { timeout: 20_000 });
    await p.selectOption('#role', String((by(role) as unknown as { id: number }).id)).catch(() => {});
    await ask(p, 'show tech events this week');
    ok(`${role}: Events board view renders`, await viewHas(p, '.card, .event, [class*=event]'));
    ok(
      `${role}: no "did not start" error`,
      !/did not start within|could not render|could not start/i.test(await visibleText(p)),
    );
    if (role === 'organizer') {
      await ask(p, 'show analytics');
      ok('organizer: Analytics view renders', await viewHas(p, '.kpi, .bar, svg, canvas, [class*=kpi]'));
    }
    await ctx.close();
  }
  if (by('student')) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(`admin: ${e.message}`));
    await login(p, by('admin'));
    ok('admin: login with 2FA', true);
    for (const pg of ['users', 'requests', 'events', 'audit', 'health', 'settings']) {
      await p.goto(`${base}/admin/${pg}`);
      await p.waitForSelector('.pg-admin .pg-main', { timeout: 15_000 });
      ok(`admin: /admin/${pg} loads`, !(await p.textContent('.pg-main'))!.includes('Something went wrong'));
    }
    await ctx.close();
  }
} catch (e) {
  ok('script', false, (e as Error).message.split('\n').slice(0, 6).join(' '));
}
ok('no uncaught page errors', errs.length === 0, errs.join('; '));
await browser.close();
console.log(bad ? `LIVE CHECK: FAIL (${bad})` : 'LIVE CHECK: PASS');
process.exit(bad ? 1 : 0);
