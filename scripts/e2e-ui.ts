/**
 * Host UI regression check in BOTH Chromium and WebKit (Safari's engine), at 1280x800.
 * Fails if: the stylesheet is not applied, the user dropdown is empty, any page request fails
 * (e.g. Safari upgrading http://localhost to https), or the events board does not render.
 * Also saves the four reference screenshots (Chromium) to docs/screenshots/ui-*.png.
 * Usage: npm run test:ui
 * Browsers (once, stored in node_modules):
 *   PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell webkit
 */
import { chromium, webkit, type BrowserType, type Frame, type Page } from '@playwright/test';
import { freePort, reseed, useSmokeEnv } from './lib/demoEnv.js';

useSmokeEnv();
reseed();
const { startHost } = await import('../host/src/server.js');
const { loadHostConfig } = await import('../host/src/config.js');
const { loadSeededUsers } = await import('../host/src/mcpClient.js');

const [hp, sp] = [await freePort(), await freePort()];
const host = await startHost(
  loadHostConfig({ ...process.env, MCP_TRANSPORT: 'stdio', HOST_PORT: String(hp), SANDBOX_PORT: String(sp) }),
  { quiet: true },
);
const seededUsers = loadSeededUsers(process.env.CAMPUSPULSE_KEYS_FILE).length;
let failures = 0;

async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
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

async function run(type: BrowserType, shots: boolean): Promise<void> {
  console.log(`\n${type.name()}`);
  const browser = await type.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  const shot = async (file: string) => {
    if (shots) await page.screenshot({ path: `docs/screenshots/${file}` });
  };

  try {
    await page.goto(host.hostUrl, { waitUntil: 'load' });

    await check('stylesheet is loaded and applied', async () => {
      const ok = await page.evaluate(() =>
        [...document.styleSheets].some(
          (s) => (s.href ?? '').endsWith('/styles.css') && s.cssRules.length > 50,
        ),
      );
      if (!ok) throw new Error('styles.css missing or empty');
      const display = await page.$eval('.topbar', (e) => getComputedStyle(e).display);
      if (display !== 'flex') throw new Error(`header not styled (display: ${display})`);
      const font = await page.$eval('body', (e) => getComputedStyle(e).fontFamily);
      if (/^"?Times/i.test(font)) throw new Error(`default serif font: ${font}`);
      return `header flex, font ${font.split(',')[0]}`;
    });

    await check('user dropdown lists every seeded user, grouped by role', async () => {
      await page.waitForSelector('#role option[data-role]', { state: 'attached', timeout: 10_000 });
      const opts = await page.$$eval('#role option[data-role]', (o) =>
        o.map((x) => (x as HTMLOptionElement).dataset.role),
      );
      const groups = await page.$$eval('#role optgroup', (g) =>
        g.map((x) => (x as HTMLOptGroupElement).label),
      );
      if (opts.length !== seededUsers) throw new Error(`${opts.length} options, expected ${seededUsers}`);
      if (groups.join() !== 'Admin,Organizers,Students') throw new Error(`groups: ${groups.join()}`);
      await page.waitForSelector('text=signed in as student');
      return `${opts.length} users in ${groups.length} groups`;
    });
    await page.waitForTimeout(300);
    await shot('ui-a-empty.png');

    await check('"show tech events this week" renders the events board card', async () => {
      await page.fill('#input', 'show tech events this week');
      await page.press('#input', 'Enter');
      await page.waitForSelector('.chip.ok:has-text("search_events")', { timeout: 20_000 });
      const f = await viewFrame(page, 'article.card');
      const cards = await f.$$('article.card');
      if (!cards.length) throw new Error('board rendered no cards');
      await page.waitForSelector('.view-body:not(.loading)');
      return `${cards.length} cards; chip "${(await page.textContent('.chip'))?.trim()}"`;
    });
    await page.waitForTimeout(600);
    await page
      .locator('.msg.user')
      .last()
      .evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.click('#toggle-inspector'); // hide: (b) shows the chat at full width
    await page.waitForTimeout(200);
    await shot('ui-b-events-board.png');

    await check('inspector opens with colour-coded request/response entries', async () => {
      await page.click('#toggle-inspector');
      await page.waitForSelector('#log li.k-request', { timeout: 5000 });
      const req = await page.$$eval('#log li.k-request', (l) => l.length);
      const res = await page.$$eval('#log li.k-response', (l) => l.length);
      if (!res) throw new Error('no response entries');
      return `${req} requests, ${res} responses`;
    });
    await page.locator('#log li.k-request:has-text("tools/call")').first().locator('summary').click();
    await page.waitForTimeout(200);
    await shot('ui-c-inspector.png');

    await check('dark theme applies to host and view', async () => {
      await page.click('#theme');
      const bg = await page.$eval('body', (e) => getComputedStyle(e).backgroundColor);
      if (bg !== 'rgb(14, 16, 20)') throw new Error(`body background ${bg}`);
      const f = await viewFrame(page, 'article.card');
      await f.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, {
        timeout: 5000,
      });
      return bg;
    });
    await page.waitForTimeout(500);
    await shot('ui-d-dark.png');

    await check('switching user reconnects as that user', async () => {
      const org = await page.$eval(
        '#role option[data-role="organizer"]',
        (o) => (o as HTMLOptionElement).value,
      );
      await page.selectOption('#role', org);
      await page.waitForSelector('text=signed in as organizer');
      await page.waitForSelector('#log li:has-text("organizer #")', { state: 'attached', timeout: 15_000 });
      return `user #${org}`;
    });

    await check('no failed requests or page errors', async () => {
      if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
    });
  } finally {
    await browser.close();
  }
}

try {
  await run(chromium, true);
  await run(webkit, false);
} finally {
  await host.close();
}
console.log(failures ? '\nUI CHECK: FAIL' : '\nUI CHECK: PASS (screenshots in docs/screenshots/ui-*.png)');
process.exit(failures ? 1 : 0);
