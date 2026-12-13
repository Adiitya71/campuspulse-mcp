/**
 * Real-browser end-to-end check of the host (headless Chromium via Playwright):
 * chat -> tool call -> ui:// view rendered in the double-iframe sandbox -> Register clicked
 * INSIDE the sandboxed view (callServerTool) -> role switch -> theme propagation.
 * Runs over the stdio transport (the UI test, npm run test:ui, covers HTTP, both engines and the layout).
 * Usage: npm run test:e2e
 * Needs the browser once: PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell
 */
import { chromium, type Frame, type Page } from '@playwright/test';
import { freePort, reseed, useSmokeEnv } from './lib/demoEnv.js';

useSmokeEnv();
await reseed();
const { startHost } = await import('../host/src/server.js');
const { loadHostConfig } = await import('../host/src/config.js');

const [hp, sp] = [await freePort(), await freePort()];
const host = await startHost(
  loadHostConfig({ ...process.env, MCP_TRANSPORT: 'stdio', HOST_PORT: String(hp), SANDBOX_PORT: String(sp) }),
  { quiet: true },
);
const browser = await chromium.launch();
/** Types a message into the composer and sends it. */
const say = async (p: Page, text: string) => {
  await p.fill('#input', text);
  await p.press('#input', 'Enter');
};
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(e.message));

let failures = 0;
async function step(name: string, fn: () => Promise<string | void>) {
  try {
    const d = await fn();
    console.log(`  ✔ ${name}${d ? ` (${d})` : ''}`);
  } catch (e) {
    failures++;
    console.log(`  ✘ ${name}: ${(e as Error).message.split('\n')[0]}`);
  }
}

/** The view lives two frames down: host page -> sandbox proxy (other origin) -> srcdoc view. */
async function viewFrame(p: Page, selector: string): Promise<Frame> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const frames = p.frames().filter((f) => f.parentFrame()?.url().includes('/sandbox.html'));
    const f = frames.at(-1);
    if (f && (await f.$(selector).catch(() => null))) return f;
    if (Date.now() > deadline) throw new Error(`no view frame with ${selector}`);
    await p.waitForTimeout(100);
  }
}

try {
  await page.goto(`${host.hostUrl}/app/chat`);
  await step('host page loads with role switcher and inspector', async () => {
    await page.waitForSelector('#role option', { state: 'attached' });
    await page.waitForSelector('#meta[data-state="ok"]');
    return ((await page.textContent('#meta')) ?? '').replace(/\s+/g, ' ').trim();
  });

  await step('student asks "Find tech events": events board renders inside the sandbox', async () => {
    await say(page, 'show tech events this week');
    const f = await viewFrame(page, 'article.card');
    const cards = await f.$$('article.card');
    const proxyOrigin = new URL(f.parentFrame()!.url()).origin;
    const viewOrigin = await f.evaluate(() => location.origin);
    if (proxyOrigin === new URL(host.hostUrl).origin) throw new Error('proxy must be cross-origin');
    if (viewOrigin !== 'null') throw new Error(`view origin should be opaque, got ${viewOrigin}`);
    return `${cards.length} cards; proxy ${proxyOrigin}; view origin ${viewOrigin}`;
  });

  await step('clicking Register inside the view calls the server (callServerTool)', async () => {
    const f = await viewFrame(page, 'article.card');
    await f.locator('article.card button:has-text("Register")').first().click();
    await f.waitForSelector('button:has-text("Registered ✓")', { timeout: 10_000 });
    return 'button shows Registered ✓';
  });

  await step('inspector shows the JSON-RPC and bridge traffic', async () => {
    if (!(await page.isVisible('#inspector'))) await page.click('.rail-item[data-nav="inspector"]');
    await page.waitForSelector('#log li:has-text("tools/call")');
    const n = await page.$$eval('#log li', (l) => l.length);
    await page.click('#tab-bridge'); // view <-> host traffic has its own tab
    await page.waitForSelector('#log li[data-transport="postMessage"]', { timeout: 5000 }).catch(() => {
      throw new Error('no bridge messages');
    });
    const bridge = await page.$$eval('#log li[data-transport="postMessage"]', (l) => l.length);
    await page.click('#tab-requests');
    return `${n} entries, ${bridge} bridge`;
  });

  await step('theme toggle propagates into the view (host context)', async () => {
    await page.click('#theme');
    const f = await viewFrame(page, 'article.card');
    await f.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
  });

  await step('student asking for analytics: tool not available to the role', async () => {
    await say(page, 'show registration analytics');
    await page.waitForSelector('text=not available to your role');
  });

  await step('switch to organizer: weather-aware schedule view renders', async () => {
    const organizerId = await page.$eval(
      '#role option[data-role="organizer"]',
      (o) => (o as HTMLOptionElement).value,
    );
    await page.selectOption('#role', organizerId);
    await page.waitForFunction(() => document.body.dataset.role === 'organizer');
    await page.waitForSelector('#meta[data-state="ok"]');
    await say(page, 'best slot for a tech talk');
    const f = await viewFrame(page, '.block.slot');
    return `${await f.$$eval('.block.slot', (l) => l.length)} suggested slots`;
  });

  await step('organizer analytics: dashboard bar chart renders', async () => {
    await say(page, 'show registration analytics');
    const f = await viewFrame(page, '.kpi');
    return `${await f.$$eval('.kpi', (l) => l.length)} KPI tiles, ${await f.$$eval('.bar', (l) => l.length)} category bars`;
  });

  await step('no uncaught errors in the page', async () => {
    const real = consoleErrors.filter((e) => !/favicon/.test(e));
    if (real.length) throw new Error(real.join(' | '));
  });
} finally {
  await browser.close();
  await host.close();
}
console.log(failures ? 'E2E: FAIL' : 'E2E: PASS');
process.exit(failures ? 1 : 0);
