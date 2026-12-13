/**
 * Screenshot matrix for the README and the viva: Chromium and WebKit × 1440×900, 1024×768, 390×844 ×
 * light and dark, all of the same populated scene (a student asks for tech events), plus a few extra scenes
 * in Chromium. Runs against an isolated, freshly seeded stack with the mock LLM, so the pictures are
 * reproducible. Reduced motion is on so animations are already at their end state.
 *
 * Usage: npm run screenshots  ->  docs/screenshots/<scene>-<engine>-<width>-<theme>.png
 */
import fs from 'node:fs';
import { chromium, webkit, type BrowserType, type Frame, type Page } from '@playwright/test';
import { startUiStack } from './lib/uiStack.js';

const OUT = 'docs/screenshots';
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.rmSync(`${OUT}/${f}`);

const stack = await startUiStack();
const { host, users } = stack;
const SIZES = [
  { w: 1440, h: 900 },
  { w: 1024, h: 768 },
  { w: 390, h: 844 },
] as const;
const THEMES = ['light', 'dark'] as const;

async function viewFrame(p: Page, selector: string): Promise<Frame> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const f = p
      .frames()
      .filter((x) => x.parentFrame()?.url().includes('/sandbox.html'))
      .at(-1);
    if (f && (await f.$(selector).catch(() => null))) return f;
    if (Date.now() > deadline) throw new Error(`no view frame containing ${selector}`);
    await p.waitForTimeout(100);
  }
}
async function open(type: BrowserType, w: number, h: number, theme: string, role = 'student') {
  const browser = await type.launch();
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    colorScheme: theme as 'light' | 'dark',
    reducedMotion: 'reduce',
    // 1x on purpose: Playwright's bundled headless Chromium mis-sizes cross-origin iframes at 2x (the view
    // gets half its width); real Chrome and WebKit are fine, but the shots must be reproducible anywhere.
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  // Fixed theme for the run (the "system" preference would also work; this keeps the toggle state explicit).
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('cp-theme', t);
      localStorage.setItem('cp-tab', 'requests');
    } catch {
      /* sandboxed frames have no storage */
    }
  }, theme);
  await page.goto(`${host.hostUrl}/app/chat`, { waitUntil: 'load' });
  await page.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
  if (role !== 'student') {
    const u = users.find((x) => x.role === role)!;
    await page.selectOption('#role', String(u.id));
    await page.waitForFunction((r) => document.body.dataset.role === r, role);
    await page.waitForSelector('#meta[data-state="ok"]');
  }
  await page.waitForSelector('.welcome-title');
  return { browser, page };
}
async function ask(p: Page, text: string): Promise<void> {
  const n = await p.$$eval('.msg.assistant', (l) => l.length);
  await p.fill('#input', text);
  await p.press('#input', 'Enter');
  await p.waitForFunction(
    (c) => {
      const l = document.querySelectorAll('.msg.assistant');
      return l.length > c && !l[l.length - 1]!.hasAttribute('aria-busy');
    },
    n,
    { timeout: 25_000 },
  );
}
async function settle(p: Page, scrollToTurn = true): Promise<void> {
  await p.waitForSelector('.view-body:not(.loading)', { timeout: 20_000 }).catch(() => undefined);
  await p.evaluate(() => document.fonts.ready);
  // Frame the view: scroll the chat so the latest view card sits just below the top bar.
  if (scrollToTurn)
    await p.evaluate(() => {
      const card = [...document.querySelectorAll('.view-card')].at(-1);
      const sc = document.getElementById('chat-scroll');
      if (card && sc) sc.scrollTop += card.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12;
    });
  await p.waitForTimeout(700);
}
async function shot(p: Page, name: string): Promise<void> {
  await p.evaluate(() => document.getElementById('toasts')?.replaceChildren()); // role-switch toast is noise
  await p.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`  ${name}.png`);
}

try {
  // ---- the matrix: same scene everywhere ----
  for (const type of [chromium, webkit]) {
    const engine = type.name();
    for (const { w, h } of SIZES) {
      for (const theme of THEMES) {
        const { browser, page } = await open(type, w, h, theme);
        await ask(page, 'show tech events this week');
        await viewFrame(page, 'article.card');
        await settle(page);
        await shot(page, `chat-${engine}-${w}-${theme}`);
        await browser.close();
      }
    }
  }
  // ---- extra scenes (Chromium, desktop) ----
  for (const theme of THEMES) {
    let s = await open(chromium, 1440, 900, theme);
    await shot(s.page, `welcome-chromium-1440-${theme}`);
    await s.page.keyboard.press('ControlOrMeta+KeyK');
    await s.page.waitForSelector('#palette[open]');
    await s.page.keyboard.type('ev');
    await s.page.waitForTimeout(300);
    await shot(s.page, `palette-chromium-1440-${theme}`);
    await s.browser.close();

    s = await open(chromium, 1440, 1100, theme, 'organizer');
    await ask(s.page, 'show analytics');
    await viewFrame(s.page, '.kpi');
    await settle(s.page);
    await shot(s.page, `analytics-chromium-1440-${theme}`);
    await s.browser.close();

    s = await open(chromium, 1440, 1500, theme, 'admin');
    await ask(s.page, 'tell me about event #13');
    await viewFrame(s.page, '.hero h1');
    await settle(s.page);
    await shot(s.page, `event-detail-chromium-1440-${theme}`);
    await s.browser.close();
  }
} finally {
  await stack.close();
}
console.log(`\n${fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).length} screenshots in ${OUT}/`);
