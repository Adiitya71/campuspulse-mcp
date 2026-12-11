/**
 * Host UI test in BOTH Chromium and WebKit (Safari's engine) at 1280x800, against the README setup:
 * the MCP server over Streamable HTTP + the host with MCP_TRANSPORT=http (mock LLM).
 *
 * Clicks every option and button in the host UI and FAILS on any main-frame navigation, console
 * error, page error or failed request, and if: the stylesheet is missing, the user dropdown is
 * empty, the status stays on "Connecting…", or the events board does not render.
 * Also checks the error states (MCP server down -> red banner + Retry; app script blocked ->
 * boot banner) and saves screenshots: docs/screenshots/ui-<engine>-{a-empty,b-events-board,c-inspector,d-dark}.png
 *
 * Usage: npm run test:ui
 * Browsers (once, stored in node_modules):
 *   PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell webkit
 */
import type { AddressInfo } from 'node:net';
import { chromium, webkit, type BrowserType, type Frame, type Page } from '@playwright/test';
import { freePort, reseed, useSmokeEnv } from './lib/demoEnv.js';

useSmokeEnv();
reseed();
const { loadConfig } = await import('../server/src/config.js');
const { bootstrap } = await import('../server/src/bootstrap.js');
const { createHttpApp } = await import('../server/src/http/app.js');
const { startHost } = await import('../host/src/server.js');
const { loadHostConfig } = await import('../host/src/config.js');
const { loadSeededUsers } = await import('../host/src/mcpClient.js');

// MCP server over Streamable HTTP (in-process, isolated smoke DB).
const deps = bootstrap(loadConfig());
const mcp = createHttpApp(deps).listen(0, '127.0.0.1');
await new Promise((r) => mcp.once('listening', r));
const mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

const hostEnv = async (extra: Record<string, string>) => {
  const [hp, sp] = [await freePort(), await freePort()];
  return loadHostConfig({ ...process.env, HOST_PORT: String(hp), SANDBOX_PORT: String(sp), ...extra });
};
const host = await startHost(await hostEnv({ MCP_TRANSPORT: 'http', MCP_URL: mcpUrl }), { quiet: true });
// A host whose MCP server is down, for the error state.
const deadPort = await freePort();
const brokenHost = await startHost(
  await hostEnv({
    MCP_TRANSPORT: 'http',
    MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
    MCP_CONNECT_TIMEOUT_MS: '3000',
  }),
  { quiet: true },
);
const users = loadSeededUsers(process.env.CAMPUSPULSE_KEYS_FILE);

let failures = 0;
let passes = 0;
let current = 'page load';
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  current = name;
  try {
    const d = await fn();
    passes++;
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

const connected = (p: Page) =>
  p.waitForFunction(() => document.querySelector('#meta')?.getAttribute('data-state') === 'ok', null, {
    timeout: 15_000,
  });
/** Clicks something that sends a prompt and waits for the assistant's answer. */
async function ask(p: Page, clickSelector: string): Promise<string> {
  const before = await p.$$eval('.msg.assistant .body > .bubble', (b) => b.length);
  await p.click(clickSelector);
  await p.waitForFunction(
    (n) => document.querySelectorAll('.msg.assistant .body > .bubble').length > n,
    before,
    { timeout: 20_000 },
  );
  return (await p.$$eval('.msg.assistant .body > .bubble', (b) => b.at(-1)!.textContent ?? '')).slice(0, 60);
}

async function run(type: BrowserType): Promise<void> {
  const engine = type.name();
  console.log(`\n${engine}`);
  const browser = await type.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const problems: string[] = [];
  let loaded = false;
  page.on('requestfailed', (r) => {
    // Views torn down on user switch can cancel their own in-flight sandbox loads; anything else is a bug.
    if (r.url().includes('/sandbox.html') && /cancel|abort/i.test(r.failure()?.errorText ?? '')) return;
    problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !shooting)
      problems.push(`console error during "${current}": ${m.text()} [at ${m.location().url || 'unknown'}]`);
  });
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame() && loaded) problems.push(`unexpected navigation to ${f.url()}`);
  });
  // Playwright's WebKit screenshot injects its own <style> into the page, which our CSP (rightly) blocks
  // and logs. Console messages are ignored only while a screenshot is being taken.
  let shooting = false;
  const shot = async (n: string) => {
    shooting = true;
    await page.screenshot({ path: `docs/screenshots/ui-${engine}-${n}.png` });
    await page.waitForTimeout(50);
    shooting = false;
  };

  try {
    await page.goto(host.hostUrl, { waitUntil: 'load' });
    loaded = true;

    await check('host URL is plain http and the stylesheet is text/css and applied', async () => {
      if (!host.hostUrl.startsWith('http://')) throw new Error(`host URL is not http: ${host.hostUrl}`);
      const doc = await page.request.get(host.hostUrl);
      if (/upgrade-insecure-requests/.test(doc.headers()['content-security-policy'] ?? ''))
        throw new Error('page asks the browser to upgrade to https');
      if (doc.headers()['strict-transport-security']) throw new Error('page sends HSTS over http');
      if (!/no-store/.test(doc.headers()['cache-control'] ?? ''))
        throw new Error('page may be cached (stale headers)');
      const r = await page.request.get(`${host.hostUrl}/styles.css`);
      if (!r.headers()['content-type']?.startsWith('text/css'))
        throw new Error(`content-type ${r.headers()['content-type']}`);
      const ok = await page.evaluate(() =>
        [...document.styleSheets].some(
          (s) => /\/styles\.css(\?|$)/.test(s.href ?? '') && s.cssRules.length > 50,
        ),
      );
      if (!ok) throw new Error('styles.css missing or empty');
      const layout = await page.$eval('.layout', (e) => getComputedStyle(e).display);
      const font = await page.$eval('body', (e) => getComputedStyle(e).fontFamily);
      if (layout !== 'grid') throw new Error(`page layout not applied (display: ${layout})`);
      if (/^"?Times/i.test(font)) throw new Error(`default serif font: ${font}`);
      return `layout grid, font ${font.split(',')[0]}`;
    });

    await check('status reaches "Connected" (never stuck on "Connecting…")', async () => {
      await connected(page);
      // A new MCP connection must show its initialize handshake (catches the SSE start race). The host
      // caches one connection per user, so a later engine may reuse the default student's connection:
      // then the inspector must show its empty state instead of stale entries.
      const first = await page
        .waitForSelector('#log li:first-child .method', { timeout: 5_000 })
        .then((e) => e.textContent())
        .catch(() => null);
      if (first === null) {
        if (await page.isHidden('#log-empty'))
          throw new Error('inspector shows neither initialize nor its empty state');
      } else if (!first.startsWith('initialize'))
        throw new Error(`inspector starts with "${first}", not initialize`);
      return (await page.textContent('#meta'))?.trim();
    });

    await check('user dropdown lists every seeded user, grouped by role', async () => {
      const opts = await page.$$eval('#role option[data-role]', (o) => o.length);
      const groups = await page.$$eval('#role optgroup', (g) =>
        g.map((x) => (x as HTMLOptGroupElement).label),
      );
      if (opts !== users.length) throw new Error(`${opts} options, expected ${users.length}`);
      if (groups.join() !== 'Admin,Organizers,Students') throw new Error(`groups: ${groups.join()}`);
      await page.waitForSelector('text=signed in as student');
      return `${opts} users in ${groups.length} groups`;
    });
    await page.waitForTimeout(300);
    await shot('a-empty');

    await check('"show tech events this week" (typed + Enter) renders the events board card', async () => {
      await page.fill('#input', 'show tech events this week');
      await page.press('#input', 'Enter');
      await page.waitForSelector('.chip.ok:has-text("search_events")', { timeout: 20_000 });
      const f = await viewFrame(page, 'article.card');
      const cards = await f.$$('article.card');
      if (!cards.length) throw new Error('board rendered no cards');
      await page.waitForSelector('.view-body:not(.loading)');
      return `${cards.length} cards`;
    });
    await page.click('#toggle-inspector'); // (b) shows the chat at full width
    await page.waitForTimeout(600);
    await page
      .locator('.msg.user')
      .last()
      .evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(200);
    await shot('b-events-board');

    await check('tool chip toggles its arguments/result', async () => {
      await page.click('.chip >> nth=0');
      await page.waitForSelector('.chip-detail:not([hidden]) pre');
      await page.click('.chip >> nth=0');
      if (await page.$('.chip-detail:not([hidden])')) throw new Error('detail did not close');
    });

    await check('Register inside the sandboxed view calls the server (callServerTool)', async () => {
      const f = await viewFrame(page, 'article.card');
      await f.locator('article.card button:has-text("Register")').first().click();
      // Both engines share one database: the second engine finds the student already registered.
      await f.waitForSelector('button:has-text("Registered ✓"), button:has-text("Already registered")', {
        timeout: 10_000,
      });
      return (await f.textContent('article.card button:disabled, article.card button >> nth=0'))?.trim();
    });

    await check('inspector: opens with colour-coded request/response entries, entry expands', async () => {
      await page.click('#toggle-inspector');
      await page.waitForSelector('#log li.k-request');
      const req = await page.$$eval('#log li.k-request', (l) => l.length);
      const res = await page.$$eval('#log li.k-response', (l) => l.length);
      if (!res) throw new Error('no response entries');
      const colours = await page.$$eval('#log li.k-request, #log li.k-response', (l) => [
        ...new Set(l.map((x) => getComputedStyle(x).borderLeftColor)),
      ]);
      if (colours.length < 2) throw new Error('requests and responses are not colour-coded');
      await page.locator('#log li.k-request:has-text("tools/call") summary').first().click();
      await page.waitForSelector('#log details[open] pre');
      await page.waitForTimeout(150);
      await shot('c-inspector');
      return `${req} requests / ${res} responses, ${colours.length} colours`;
    });

    await check('dark theme applies to host and view', async () => {
      await page.click('#theme');
      // The scheme is dark and the page background really is dark (luminance from a canvas pixel).
      const { scheme, bg, lum } = await page.evaluate(() => {
        const c = document.createElement('canvas').getContext('2d')!;
        const bg = getComputedStyle(document.body).backgroundColor;
        c.fillStyle = bg;
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
        return {
          scheme: document.documentElement.dataset.scheme,
          bg,
          lum: (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255,
        };
      });
      if (scheme !== 'dark' || lum > 0.15)
        throw new Error(`scheme ${scheme}, body background ${bg} (luminance ${lum.toFixed(2)})`);
      const f = await viewFrame(page, 'article.card');
      await f.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, {
        timeout: 5000,
      });
      await page
        .locator('.msg.user')
        .first()
        .evaluate((e) => e.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(400);
      await shot('d-dark');
      await page.click('#theme');
      return bg;
    });

    await check('inspector controls: filters (with empty state), clear, close, reopen', async () => {
      await page.click('#show-bridge');
      const hiddenBridge = await page.$$eval('#log li[data-transport="postMessage"]', (l) =>
        l.every((x) => (x as HTMLElement).hidden),
      );
      if (!hiddenBridge) throw new Error('bridge filter did not hide bridge entries');
      await page.click('#show-bridge');
      await page.click('#show-notifs');
      await page.click('#show-notifs');
      await page.click('#clear-inspector');
      await page.waitForSelector('#log-empty:not([hidden]) >> text=No messages yet');
      await page.click('#close-inspector');
      if (await page.isVisible('#inspector')) throw new Error('close did not hide the inspector');
      await page.click('#toggle-inspector');
      if (!(await page.isVisible('#inspector'))) throw new Error('toggle did not reopen the inspector');
    });

    await check('every student suggestion chip answers', async () => {
      const n = await page.$$eval('#suggestions button', (b) => b.length);
      for (let i = 0; i < n; i++) await ask(page, `#suggestions button >> nth=${i}`);
      await page.waitForSelector('text=not available to your role');
      return `${n} chips`;
    });

    await check('Send button sends the typed message', async () => {
      await page.fill('#input', 'help');
      const before = await page.$$eval('.msg.user', (l) => l.length);
      await page.click('#send');
      await page.waitForFunction((n) => document.querySelectorAll('.msg.user').length > n, before);
    });

    await check('every user in the dropdown connects with their own key', async () => {
      for (const u of users) {
        await page.selectOption('#role', String(u.id));
        await page.waitForSelector(`text=signed in as ${u.role}`, { timeout: 15_000 });
        await connected(page);
        const badge = await page.getAttribute('#who', 'data-role');
        if (badge !== u.role) throw new Error(`badge ${badge} for ${u.name}`);
      }
      return `${users.length} users`;
    });

    await check('welcome cards (admin) answer', async () => {
      const admin = String(users.find((u) => u.role === 'admin')!.id);
      const other = String(users.find((u) => u.role === 'organizer')!.id);
      await page.selectOption('#role', admin);
      await connected(page);
      const n = await page.$$eval('.welcome .cards button', (b) => b.length);
      for (let i = 0; i < n; i++) {
        if (i > 0) {
          await page.selectOption('#role', other);
          await connected(page);
          await page.selectOption('#role', admin);
          await connected(page);
        }
        await ask(page, `.welcome .cards button >> nth=${i}`);
      }
      return `${n} cards`;
    });

    await check('no navigation, console error, page error or failed request', async () => {
      if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
    });
    await ctx.close();

    // ---- error state: MCP server unreachable ----
    await check('MCP server down: red banner with reason + Retry, never stuck on "Connecting…"', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.goto(brokenHost.hostUrl);
      await p.waitForSelector('#conn-error:not([hidden])', { timeout: 15_000 });
      const reason = (await p.textContent('#conn-error-reason')) ?? '';
      if (!/Could not connect to the MCP server/.test(reason)) throw new Error(`reason: ${reason}`);
      if ((await p.getAttribute('#meta', 'data-state')) !== 'error')
        throw new Error('status not in error state');
      await p.click('#conn-retry');
      await p.waitForSelector('#conn-error:not([hidden])', { timeout: 15_000 });
      if (engine === 'chromium')
        await p.screenshot({ path: 'docs/screenshots/ui-error-state.png', caret: 'initial' });
      await p.close();
      return reason.slice(0, 70) + '…';
    });

    // ---- boot check: app script blocked (what an https upgrade does) ----
    await check('app script blocked: boot banner explains and links to http://127.0.0.1', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.route('**/app.js*', (r) => r.abort());
      await p.goto(host.hostUrl.replace('127.0.0.1', 'localhost'));
      await p.waitForSelector('.boot-banner', { timeout: 12_000 });
      const href = await p.getAttribute('.boot-banner a', 'href');
      if (!href?.startsWith('http://127.0.0.1:')) throw new Error(`link ${href}`);
      await p.close();
      return href;
    });

    // ---- the view must start when framed from either host origin (localhost too) ----
    await check(
      'sandbox headers allow framing: frame-ancestors = host origins, no X-Frame-Options, CORP cross-origin',
      async () => {
        const sb = new URL('/sandbox.html', host.sandboxUrl);
        sb.searchParams.set('host', host.hostUrl);
        const r = await fetch(sb);
        const h = Object.fromEntries(r.headers);
        if (h['x-frame-options']) throw new Error(`X-Frame-Options: ${h['x-frame-options']}`);
        const fa = /frame-ancestors ([^;]+)/.exec(h['content-security-policy'] ?? '')?.[1] ?? '';
        for (const o of [host.hostUrl, host.hostUrl.replace('127.0.0.1', 'localhost')])
          if (!fa.split(' ').includes(o)) throw new Error(`frame-ancestors lacks ${o}: ${fa}`);
        if (h['cross-origin-resource-policy'] !== 'cross-origin')
          throw new Error(`CORP ${h['cross-origin-resource-policy']}`);
        return fa;
      },
    );
    await check(
      'framed from http://localhost: "Show tech events this week" renders the board, no "could not render"',
      async () => {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors: string[] = [];
        p.on('pageerror', (e) => errors.push(e.message));
        await p.goto(host.hostUrl.replace('127.0.0.1', 'localhost'));
        await p.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
        if (!(await p.isHidden('#conn-error'))) throw new Error('connection banner visible while connected');
        if (await p.getAttribute('#conn-error', 'role'))
          throw new Error('hidden banner still has role=alert');
        await p.click('#suggestions >> text=/show tech events this week/i');
        const outcome = await Promise.race([
          p
            .waitForSelector('.view-error', { timeout: 25_000 })
            .then(async (e) => `ERROR ${await e.textContent()}`),
          viewFrame(p, 'article.card').then(() => 'board'),
        ]);
        if (outcome !== 'board') throw new Error(outcome);
        if (await p.locator('text=/could not render/i').count()) throw new Error('"could not render" shown');
        await p.waitForSelector('#log li:has-text("ui/initialize")', { timeout: 10_000 });
        if (errors.length) throw new Error(errors.join('; '));
        await p.close();
        return 'board + bridge ui/initialize in inspector';
      },
    );
  } finally {
    await browser.close();
  }
}

try {
  await run(chromium);
  await run(webkit);
} finally {
  await host.close();
  await brokenHost.close();
  await new Promise((r) => mcp.close(r));
  deps.repos.db.close();
}
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? 'UI CHECK: FAIL' : 'UI CHECK: PASS (screenshots in docs/screenshots/ui-*.png)');
process.exit(failures ? 1 : 0);
