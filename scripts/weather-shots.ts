/**
 * Screenshots of the Events board (ui://campuspulse/events.html) in dark and light, against an isolated stack
 * whose Open-Meteo is a local stub (varied rain chances and temperatures, so every chip kind shows).
 * Usage: npm run weather:shots -- <tag>   ->  docs/screenshots/weather-<tag>-events-<theme>.png
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Frame, type Page } from '@playwright/test';
import { useSmokeEnv } from './lib/demoEnv.js';

const tag = process.argv[2] ?? 'shot';
const OUT = 'docs/screenshots';
fs.mkdirSync(OUT, { recursive: true });

// Stub forecast: 16 days from today in the requested time zone; rain 80/10/45/0 cycle, 22 °C (one -3 °C day).
const stub = http.createServer((req, res) => {
  const tz = new URL(req.url ?? '/', 'http://x').searchParams.get('timezone') ?? 'UTC';
  const time: string[] = [];
  for (let i = 0; i < 16; i++)
    time.push(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() + i * 864e5)));
  const rain = time.map((_, i) => [80, 10, 45, 0][i % 4]!);
  const tmax = time.map((_, i) => (i === 5 ? -3 : 22 + (i % 3)));
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      daily: {
        time,
        precipitation_probability_max: rain,
        temperature_2m_max: tmax,
        temperature_2m_min: tmax.map((t) => t - 8),
      },
    }),
  );
});
await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
useSmokeEnv();
process.env.SMOKE_LIVE_WEATHER = '1'; // startUiStack() calls useSmokeEnv() again; this keeps weather on
process.env.OPEN_METEO_BASE_URL = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
const { startUiStack } = await import('./lib/uiStack.js');
const stack = await startUiStack();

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

const browser = await chromium.launch();
try {
  for (const theme of ['dark', 'light'] as const) {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 1500 },
      colorScheme: theme,
      reducedMotion: 'reduce',
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    await page.addInitScript((t) => {
      try {
        localStorage.setItem('cp-theme', t);
      } catch {
        /* sandboxed frames have no storage */
      }
    }, theme);
    await page.goto(`${stack.host.hostUrl}/app/chat`, { waitUntil: 'load' });
    await page.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
    await page.waitForSelector('.welcome-title');
    await page.fill('#input', 'show events this week');
    await page.press('#input', 'Enter');
    await viewFrame(page, 'article.card');
    await page.waitForSelector('.view-body:not(.loading)', { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('.view-card')].at(-1);
      const sc = document.getElementById('chat-scroll');
      if (card && sc) sc.scrollTop += card.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12;
    });
    await page.evaluate(() => document.getElementById('toasts')?.replaceChildren());
    await page.waitForTimeout(400);
    const file = `${OUT}/weather-${tag}-events-${theme}.png`;
    await page.screenshot({ path: file });
    console.log(file);
    await ctx.close();
  }
} finally {
  await browser.close();
  await stack.close();
  stub.close();
}
process.exit(0);
