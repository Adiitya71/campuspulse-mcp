/**
 * Design screenshots of a RUNNING stack (npm run demo): login, signup, landing, style guide, chat, events,
 * My events, tickets, admin dashboard, users and audit log, in light and dark, desktop (1440) and phone (390).
 * Files go to docs/screenshots/design-<page>-<viewport>-<theme>.png. Animations are paused for stable images.
 */
import fs from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { totpAt } from '../server/src/accounts/totp.js';

const base = 'http://127.0.0.1:5173';
type U = { email: string; role: string; password: string };
const users = JSON.parse(fs.readFileSync('.keys.local.json', 'utf8')) as U[];
const by = (r: string) => users.find((u) => u.role === r)!;
const out = 'docs/screenshots';
const VIEWS = [
  { name: 'desktop', w: 1440, h: 900 },
  { name: 'phone', w: 390, h: 844 },
];
const THEMES = ['light', 'dark'] as const;

let adminSecret: string | undefined;
async function login(p: Page, u: U) {
  await p.goto(`${base}/login`);
  await p.fill('#email', u.email);
  await p.fill('#password', u.password);
  await p.click('button[type=submit]');
  if (u.role === 'admin') {
    await p.waitForSelector('.qr, #code');
    if (await p.$('.qr')) {
      adminSecret = (await p.textContent('.auth-card code'))!.trim();
      await p.fill('#code', totpAt(adminSecret, Math.floor(Date.now() / 1000)));
      await p.click('button[type=submit]');
      await p.waitForSelector('.backup-codes li');
      await p.click('text=I saved them');
    } else {
      await p.fill('#code', totpAt(adminSecret!, Math.floor(Date.now() / 1000)));
      await p.click('button[type=submit]');
    }
    await p.waitForSelector('.pg-admin .pg-main');
  } else await p.waitForSelector('.pg-portal .pg-main');
}

const browser = await chromium.launch();
const made: string[] = [];
for (const v of VIEWS)
  for (const theme of THEMES) {
    const ctx = await browser.newContext({
      viewport: { width: v.w, height: v.h },
      colorScheme: theme,
      reducedMotion: 'reduce',
    });
    await ctx.addInitScript((t) => localStorage.setItem('cp-theme', t), theme);
    let p = await ctx.newPage();
    const shot = async (name: string, wait?: string) => {
      if (wait) await p.waitForSelector(wait, { timeout: 15_000 }).catch(() => undefined);
      await p.waitForTimeout(500);
      const file = `${out}/design-${name}-${v.name}-${theme}.png`;
      await p.screenshot({ path: file });
      made.push(file);
    };
    for (const [name, path, sel] of [
      ['login', '/login', '.auth-card'],
      ['signup', '/signup', '.auth-card'],
      ['landing', '/', '.hero'],
      ['styleguide', '/dev/styleguide', '.sg'],
    ] as const) {
      await p.goto(`${base}${path}`);
      await shot(name, sel);
    }
    await login(p, by('student'));
    for (const [name, path, sel] of [
      ['events', '/app/browse', '.event-card'],
      ['my-events', '/app/my-events', '.pg-main'],
      ['tickets', '/app/tickets', '.pg-main'],
    ] as const) {
      await p.goto(`${base}${path}`);
      await shot(name, sel);
    }
    await p.goto(`${base}/app/chat`);
    await p.waitForSelector('.welcome-title', { timeout: 20_000 }).catch(() => undefined);
    await shot('chat');
    await ctx.close();
    const actx = await browser.newContext({
      viewport: { width: v.w, height: v.h },
      colorScheme: theme,
      reducedMotion: 'reduce',
    });
    await actx.addInitScript((t) => localStorage.setItem('cp-theme', t), theme);
    const ap = await actx.newPage();
    p = ap;
    await login(p, by('admin'));
    for (const [name, path] of [
      ['admin-dashboard', '/admin'],
      ['admin-users', '/admin/users'],
      ['audit-log', '/admin/audit'],
    ] as const) {
      await p.goto(`${base}${path}`);
      await shot(name, '.pg-admin .pg-main');
    }
    await actx.close();
  }
await browser.close();
console.log(made.length + ' screenshots\n' + made.join('\n'));
