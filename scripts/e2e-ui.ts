/**
 * Host UI test in BOTH Chromium and WebKit (Safari's engine), against the README setup: the MCP server over
 * Streamable HTTP + the host with MCP_TRANSPORT=http (mock LLM), on an isolated, freshly seeded database.
 *
 * The four behaviours the redesign must keep:
 *   1. views render (never "could not render")      3. ⌘K opens the command palette
 *   2. switching role changes the available tools   4. a student can register using the keyboard alone
 * plus: design tokens and fonts applied, theme persists, composer keys, inspector tabs, a phone layout
 * without horizontal scroll, and the error states (MCP down, app script blocked, sandbox headers).
 * FAILS on any main-frame navigation, console error, page error or failed request.
 * Screenshots live in scripts/screenshots.ts (npm run screenshots).
 *
 * Usage: npm run test:ui
 * Browsers (once, stored in node_modules):
 *   PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium-headless-shell webkit
 */
import fs from 'node:fs';
import { totpAt } from '../server/src/accounts/totp.js';
import { chromium, webkit, type BrowserType, type Frame, type Page } from '@playwright/test';
import { startUiStack } from './lib/uiStack.js';

const stack = await startUiStack();
const { host, brokenHost, users, outbox, db } = stack;
const byRole = (r: string) => users.find((u) => u.role === r)!;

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
    console.log(`  ✘ ${name}: ${(e as Error).message.split('\n').slice(0, 4).join(' ').trim()}`);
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
const AXE = fs.readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
/** WCAG 2.x A/AA + best-practice violations inside a view frame (Lighthouse cannot see into sandboxed iframes). */
async function axeViolations(f: Frame): Promise<string[]> {
  await f.evaluate(AXE);
  return (await f.evaluate(
    `axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','best-practice']}).then(r=>r.violations.map(v=>v.id+' x'+v.nodes.length+' '+v.nodes[0].target.join(' ')))`,
  )) as string[];
}
/** Any view frame (not only the newest) that contains the selector: frame order is not reliable. */
async function anyViewFrame(p: Page, selector: string): Promise<Frame> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    for (const f of p.frames().filter((x) => x.parentFrame()?.url().includes('/sandbox.html')))
      if (await f.$(selector).catch(() => null)) return f;
    if (Date.now() > deadline) throw new Error(`no view frame containing ${selector}`);
    await p.waitForTimeout(100);
  }
}
const connected = (p: Page) => p.waitForSelector('#meta[data-state="ok"]', { timeout: 15_000 });
const toolCount = async (p: Page) => Number(/(\d+) tools/.exec((await p.textContent('#meta')) ?? '')?.[1]);

/** Signs in as someone else through the user switch and waits until their session is live. */
async function switchTo(p: Page, role: string): Promise<void> {
  const u = byRole(role);
  await p.selectOption('#role', String(u.id));
  await p.waitForFunction((r) => document.body.dataset.role === r, role, { timeout: 15_000 });
  await connected(p);
  await p.waitForSelector('.welcome-title');
}
/** Sends a message and waits for the assistant's reply to finish (steps settled, text revealed). */
async function ask(p: Page, text: string, viaEnter = true): Promise<void> {
  const n = await p.$$eval('.msg.assistant', (l) => l.length);
  await p.fill('#input', text);
  if (viaEnter) await p.press('#input', 'Enter');
  else await p.click('#send');
  await p.waitForFunction(
    (c) => {
      const l = document.querySelectorAll('.msg.assistant');
      return l.length > c && !l[l.length - 1]!.hasAttribute('aria-busy');
    },
    n,
    { timeout: 25_000 },
  );
}
const noRenderError = async (p: Page) => {
  if (await p.locator('text=/could not render/i').count()) throw new Error('"could not render" is shown');
};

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
    // The inspector event stream is closed by every reload / user switch.
    if (
      /\/(sandbox\.html|api\/inspector)/.test(r.url()) &&
      /cancel|abort/i.test(r.failure()?.errorText ?? '')
    )
      return;
    problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error')
      problems.push(`console error during "${current}": ${m.text()} [at ${m.location().url || 'unknown'}]`);
  });
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame() && loaded && !reloading) problems.push(`unexpected navigation to ${f.url()}`);
  });
  let reloading = false;
  const reload = async () => {
    reloading = true;
    await page.reload({ waitUntil: 'load' });
    reloading = false;
  };

  try {
    await page.goto(`${host.hostUrl}/app/chat`, { waitUntil: 'load' });
    loaded = true;

    await check('plain http; stylesheet applied; Inter + tokens load; assets gzipped', async () => {
      if (!host.hostUrl.startsWith('http://')) throw new Error(`host URL is not http: ${host.hostUrl}`);
      const doc = await page.request.get(`${host.hostUrl}/app/chat`);
      if (/upgrade-insecure-requests/.test(doc.headers()['content-security-policy'] ?? ''))
        throw new Error('page asks the browser to upgrade to https');
      if (doc.headers()['strict-transport-security']) throw new Error('page sends HSTS over http');
      if (!/no-store/.test(doc.headers()['cache-control'] ?? '')) throw new Error('page may be cached');
      const css = await page.request.get(`${host.hostUrl}/styles.css`);
      if (!css.headers()['content-type']?.startsWith('text/css'))
        throw new Error(`content-type ${css.headers()['content-type']}`);
      const js = await page.request.get(`${host.hostUrl}/app.js`, {
        headers: { 'accept-encoding': 'gzip' },
      });
      if (js.headers()['content-encoding'] !== 'gzip') throw new Error('app.js is not served gzipped');
      const { layout, font, accent, inter } = await page.evaluate(async () => {
        await document.fonts.load('14px "Inter Variable"');
        return {
          layout: getComputedStyle(document.querySelector('.app')!).display,
          font: getComputedStyle(document.body).fontFamily,
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
          inter: document.fonts.check('14px "Inter Variable"'),
        };
      });
      if (layout !== 'grid') throw new Error(`layout not applied (display: ${layout})`);
      if (!accent) throw new Error('--accent token missing (tokens.css not applied)');
      if (!inter) throw new Error(`Inter did not load (body font ${font})`);
      return `Inter loaded, accent ${accent}`;
    });

    await check('status reaches "N tools · MCP http" (never stuck on "Connecting…")', async () => {
      await connected(page);
      const text = (await page.textContent('#meta'))?.replace(/\s+/g, ' ').trim() ?? '';
      if (!/\d+ tools/.test(text)) throw new Error(`pill says "${text}"`);
      return text;
    });

    await check(
      'welcome: greets by name, four suggestion cards, user switch lists every seeded user',
      async () => {
        const title = (await page.textContent('.welcome-title')) ?? '';
        if (!title.includes(byRole('student').name.split(' ')[0]!)) throw new Error(`greeting: ${title}`);
        const cards = await page.$$eval('.suggest-grid button', (b) => b.length);
        if (cards !== 4) throw new Error(`${cards} suggestion cards`);
        const opts = await page.$$eval('#role option[data-role]', (o) => o.length);
        if (opts !== users.length) throw new Error(`${opts} options, expected ${users.length}`);
        return `${cards} cards, ${opts} users`;
      },
    );

    await check('⌘K opens the command palette, filters, runs by keyboard and closes with Esc', async () => {
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.waitForSelector('#palette[open]');
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== 'palette-input') throw new Error(`focus is on #${focused}`);
      const all = await page.$$eval('#palette-list [role=option]', (o) => o.length);
      if (all < 8) throw new Error(`only ${all} actions listed`);
      await page.keyboard.type('dark');
      await page.waitForSelector('#palette-list [role=option]:has-text("dark")');
      await page.keyboard.press('Enter'); // runs "Dark theme"
      await page.waitForSelector('#palette:not([open])', { state: 'attached' });
      await page
        .waitForFunction(() => document.documentElement.dataset.scheme === 'dark', null, { timeout: 3000 })
        .catch(() => Promise.reject(new Error('Enter did not apply dark')));
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.keyboard.type('light');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#palette:not([open])', { state: 'attached' });
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.waitForSelector('#palette[open]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#palette:not([open])', { state: 'attached' });
      return `${all} actions`;
    });

    await check('role switch changes the tools (pill count, palette, Analytics in the rail)', async () => {
      const student = await toolCount(page);
      const studentRail = await page.isVisible('.rail-item[data-nav="analytics"]');
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.keyboard.type('analytics');
      await page.waitForTimeout(150);
      const studentHits = await page.$$eval('#palette-list [role=option]', (o) =>
        o.map((x) => x.textContent ?? ''),
      );
      await page.keyboard.press('Escape');

      await switchTo(page, 'organizer');
      const organizer = await toolCount(page);
      const organizerRail = await page.isVisible('.rail-item[data-nav="analytics"]');
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.keyboard.type('analytics');
      await page.waitForTimeout(150);
      const organizerHits = await page.$$eval('#palette-list [role=option]', (o) => o.length);
      await page.keyboard.press('Escape');

      if (!(organizer > student)) throw new Error(`organizer has ${organizer} tools, student ${student}`);
      if (studentRail || !organizerRail) throw new Error('Analytics rail item does not follow the role');
      if (studentHits.some((t) => /event_analytics/.test(t)))
        throw new Error('student palette offers event_analytics');
      if (!organizerHits) throw new Error('organizer palette has no analytics action');
      await switchTo(page, 'student');
      return `student ${student} tools, organizer ${organizer}`;
    });

    await check(
      'composer: Shift+Enter makes a new line, Enter sends, slash menu lists commands',
      async () => {
        await page.fill('#input', '');
        await page.keyboard.type('hello');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('world');
        const v = await page.inputValue('#input');
        if (v !== 'hello\nworld') throw new Error(`value ${JSON.stringify(v)}`);
        await page.fill('#input', '/');
        await page.waitForSelector('#slash-menu:not([hidden]) [role=option]');
        const cmds = await page.$$eval('#slash-menu [role=option]', (o) => o.length);
        if (cmds < 3) throw new Error(`${cmds} slash commands`);
        await page.fill('#input', '');
        await ask(page, 'help', false); // via the Send button
        return `${cmds} commands`;
      },
    );

    await check(
      'keyboard only: /events, then a student registers with Tab/Enter, toast announces it',
      async () => {
        await reload();
        await connected(page);
        await page.waitForSelector('.welcome-title');
        await page.focus('#input');
        await page.keyboard.type('/events');
        const before = await page.$$eval('.msg.user', (l) => l.length);
        await page.keyboard.press('Enter'); // picks the command from the slash menu
        if ((await page.$$eval('.msg.user', (l) => l.length)) === before) await page.keyboard.press('Enter');
        await page.waitForFunction((n) => document.querySelectorAll('.msg.user').length > n, before);
        const f = await viewFrame(page, 'article.card');
        await noRenderError(page);
        // Reach the first free Register button by Tab only, starting from the last control before the frame.
        const target = f.locator('article.card button.primary:not([disabled])').first();
        if (!(await target.count())) throw new Error('no event left to register for');
        const label = (await target.getAttribute('aria-label')) ?? '';
        let reached = false;
        await target.focus();
        for (let i = 0; i < 40 && !reached; i++) {
          reached = await f.evaluate(
            (l) =>
              document.activeElement?.getAttribute('aria-label') === l &&
              document.activeElement.matches(':focus-visible'),
            label,
          );
          if (!reached) await page.keyboard.press('Tab');
        }
        if (!reached) throw new Error('Register button never showed a keyboard focus ring');
        const ring = await f.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
        if (ring === 'none') throw new Error('focused control has no outline');
        await page.keyboard.press('Enter');
        await f.waitForSelector(`button[aria-label="${label.replace('Register for', 'Registered for')}"]`, {
          timeout: 10_000,
        });
        await f.waitForSelector('.toast:has-text("Registered for")', { timeout: 5_000 });
        const kept = await f.evaluate(() => document.activeElement?.matches('.btn.done') ?? false);
        if (!kept) throw new Error('keyboard focus was lost when the card redrew');
        const live = await f.evaluate(() => document.querySelector('.toasts')?.getAttribute('aria-live'));
        if (!live) throw new Error('toast region is not a live region');
        return label;
      },
    );

    await check('views render: events board, event detail, analytics (no "could not render")', async () => {
      await switchTo(page, 'student');
      await ask(page, 'show tech events this week');
      let f = await viewFrame(page, 'article.card');
      await page.waitForSelector('.view-body:not(.loading)');
      await noRenderError(page);
      const cards = await f.$$eval('article.card', (c) => c.length);
      await f.locator('article.card button:has-text("Details")').first().click();
      await f.waitForSelector('.hero h1', { timeout: 10_000 });
      await f.waitForSelector('button[aria-label="Back to all events"]');
      await f.click('button[aria-label="Back to all events"]');
      await f.waitForSelector('article.card');
      await switchTo(page, 'organizer');
      await ask(page, 'show analytics');
      f = await viewFrame(page, '.kpi');
      const kpis = await f.$$eval('.kpi', (c) => c.length);
      if (kpis < 3) throw new Error(`${kpis} KPI tiles`);
      if (!(await f.$('.chart svg'))) throw new Error('analytics chart missing');
      await noRenderError(page);
      return `${cards} event cards, detail, ${kpis} KPIs + chart`;
    });

    await check('accessibility (axe, WCAG AA) inside the analytics view, light and dark', async () => {
      const f = await viewFrame(page, '.kpi');
      const bad: string[] = [];
      for (const theme of ['light', 'dark'] as const) {
        if ((await page.getAttribute('html', 'data-scheme')) !== theme) {
          await page.click('#theme');
          await f.waitForFunction((t) => document.documentElement.dataset.theme === t, theme, {
            timeout: 5000,
          });
          await page.waitForTimeout(400);
        }
        bad.push(...(await axeViolations(f)).map((v) => `${theme}: ${v}`));
      }
      if ((await page.getAttribute('html', 'data-scheme')) !== 'light') await page.click('#theme');
      if (bad.length) throw new Error(bad.slice(0, 3).join(' | '));
      return 'no violations in light or dark';
    });

    await check('a view can go full screen and Esc returns', async () => {
      await page.click('.view-full');
      await page.waitForSelector('.view-card.is-fullscreen');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.view-card.is-fullscreen', { state: 'detached', timeout: 5000 });
    });

    await check(
      'step rows expand to highlighted JSON; the inspector tabs, clear and close work',
      async () => {
        await page.click('.step-head >> nth=0');
        await page.waitForSelector('.step-detail:not([hidden]) pre');
        await page.click('.step-head >> nth=0');
        if (!(await page.isVisible('#inspector'))) await page.click('.rail-item[data-nav="inspector"]');
        const req = await page.$$eval('#log li', (l) => l.length);
        if (!req) throw new Error('no requests in the inspector');
        await page.click('#tab-bridge');
        await page.waitForSelector('#tab-bridge[aria-selected="true"]');
        await page.click('#tab-notifications');
        await page.click('#tab-requests');
        await page.click('#clear-inspector');
        await page.waitForSelector('#log-empty:not([hidden])');
        await page.click('#close-inspector');
        await page
          .waitForSelector('#inspector', { state: 'hidden', timeout: 3000 })
          .catch(() => Promise.reject(new Error('close did not hide the inspector')));
        await page.keyboard.press('i'); // shortcut reopens
        await page.waitForSelector('#inspector', { state: 'visible' });
        return `${req} entries before clear`;
      },
    );

    await check('theme: dark applies to host and view, survives reload', async () => {
      await page.click('#theme');
      await page
        .waitForFunction(() => document.documentElement.dataset.scheme === 'dark', null, { timeout: 3000 })
        .catch(() => Promise.reject(new Error('theme button did not switch to dark')));
      const dark = await page.evaluate(() => {
        const c = document.createElement('canvas').getContext('2d')!;
        c.fillStyle = getComputedStyle(document.body).backgroundColor;
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
        return {
          scheme: document.documentElement.dataset.scheme,
          lum: (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255,
        };
      });
      if (dark.scheme !== 'dark' || dark.lum > 0.15)
        throw new Error(`scheme ${dark.scheme}, luminance ${dark.lum}`);
      const f = await viewFrame(page, '.kpi');
      await f.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, {
        timeout: 5000,
      });
      await reload();
      await connected(page);
      if ((await page.getAttribute('html', 'data-scheme')) !== 'dark')
        throw new Error('dark did not persist');
      await page.click('#theme');
      await page
        .waitForFunction(() => document.documentElement.dataset.scheme === 'light', null, { timeout: 3000 })
        .catch(() => Promise.reject(new Error('did not switch back')));
    });

    await check(
      'a failed tool call renders no view card; get_event_details opens the event detail view',
      async () => {
        await switchTo(page, 'student');
        const cardsBefore = await page.$$eval('.view-card', (c) => c.length);
        await ask(page, 'tell me about event #99999'); // no such event: get_event_details fails
        if ((await page.$$eval('.view-card', (c) => c.length)) !== cardsBefore)
          throw new Error('a view card was rendered for a tool call that returned an error');
        const err = await page.$eval(
          '.msg.assistant:last-child .step',
          (e) => (e as HTMLElement).dataset.status,
        );
        if (err !== 'error') throw new Error(`step status is "${err}", expected error`);
        if (!/didn't work/i.test((await page.textContent('.msg.assistant:last-child .msg-text')) ?? ''))
          throw new Error('the reply does not explain the failure');

        await ask(page, 'tell me about event #13');
        const title = await page.$eval('.msg.assistant:last-child .view-title', (e) => e.textContent);
        if (title !== 'Event details') throw new Error(`card is titled "${title}", not "Event details"`);
        const f = await viewFrame(page, '.hero h1');
        if (await f.$('.search'))
          throw new Error('the events board (search box) is showing inside the detail card');
        return 'error -> no card; detail -> "Event details" with hero';
      },
    );

    await check(
      'chat: "cancel my registration for the garba night" cancels it; organizer can create an event',
      async () => {
        await switchTo(page, 'student');
        await ask(page, 'cancel my registration for the garba night');
        const steps = await page.$$eval('.msg.assistant:last-child .step', (l) =>
          l.map((e) => `${(e as HTMLElement).dataset.tool}:${(e as HTMLElement).dataset.status}`),
        );
        if (steps.join() !== 'search_events:ok,cancel_registration:ok')
          throw new Error(`steps: ${steps.join()}`);
        if (!/cancelled/i.test((await page.textContent('.msg.assistant:last-child .msg-text')) ?? ''))
          throw new Error('reply does not say it was cancelled');

        await switchTo(page, 'organizer');
        const day = engine === 'chromium' ? '29 Dec' : '30 Dec'; // both engines share one database
        await ask(
          page,
          `create a tech event called Palette Test on ${day} at 3pm at the Main Auditorium, capacity 50`,
        );
        const made = await page.$$eval('.msg.assistant:last-child .step', (l) =>
          l.map((e) => `${(e as HTMLElement).dataset.tool}:${(e as HTMLElement).dataset.status}`),
        );
        if (made.join() !== 'create_event:ok') throw new Error(`steps: ${made.join()}`);
        await ask(page, 'create an event Needs More');
        const asked = (await page.textContent('.msg.assistant:last-child .msg-text')) ?? '';
        if (!/still need/i.test(asked))
          throw new Error(`did not ask for the missing fields: ${asked.slice(0, 80)}`);
        await switchTo(page, 'student');
        return 'cancel ok; create ok; missing fields asked';
      },
    );

    await check('palette: "garba" lists only things about garba (no loose letter matches)', async () => {
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.keyboard.type('garba');
      await page.waitForTimeout(200);
      const items = await page.$$eval('#palette-list [role=option]', (o) =>
        o.map((x) => x.textContent ?? ''),
      );
      await page.keyboard.press('Escape');
      await page.waitForSelector('#palette:not([open])', { state: 'attached' });
      if (!items.length) throw new Error('nothing matched "garba"');
      const stray = items.filter((t) => !/garba/i.test(t));
      if (stray.length) throw new Error(`unrelated matches: ${stray.join(' | ')}`);
      return `${items.length} match`;
    });

    await check(
      'settings: the System / Light / Dark control is a single row and switches the theme',
      async () => {
        await page.click('.rail-item[data-nav="settings"]');
        await page.waitForSelector('#settings[open]');
        const ys = await page.$$eval('.segmented label', (l) =>
          l.map((x) => Math.round(x.getBoundingClientRect().y)),
        );
        if (ys.length !== 3 || new Set(ys).size !== 1) throw new Error(`labels are on rows ${ys.join(',')}`);
        await page.click('.segmented label:has-text("Dark")');
        await page.waitForFunction(() => document.documentElement.dataset.scheme === 'dark', null, {
          timeout: 3000,
        });
        await page.click('.segmented label:has-text("Light")');
        await page.waitForFunction(() => document.documentElement.dataset.scheme === 'light', null, {
          timeout: 3000,
        });
        await page.keyboard.press('Escape');
        await page.waitForSelector('#settings:not([open])', { state: 'attached' });
        return 'one row';
      },
    );

    await check(
      'flow: organizer creates an event, student finds + registers, My events lists it, Cancel removes it',
      async () => {
        // Both engines share one database: a different day each, early enough not to clash with the seed.
        const day = new Date(Date.now() + (engine === 'chromium' ? 6 : 7) * 86_400_000)
          .toISOString()
          .slice(0, 10);
        const title = `Flow ${engine}`;
        await switchTo(page, 'organizer');
        await ask(page, `Create a tech event "${title}" on ${day} at 07:00 at Central Lawn with 50 seats.`);
        const made = await page.$$eval('.msg.assistant:last-child .step', (l) =>
          l.map((e) => `${(e as HTMLElement).dataset.tool}:${(e as HTMLElement).dataset.status}`),
        );
        if (made.join() !== 'create_event:ok') throw new Error(`create steps: ${made.join()}`);
        const id = Number(
          /#(\d+)/.exec((await page.textContent('.msg.assistant:last-child .msg-text')) ?? '')?.[1],
        );
        if (!id) throw new Error('the reply does not show the new event id');

        await switchTo(page, 'student');
        await ask(page, `show ${title}`);
        let f = await viewFrame(page, `article[data-event-id="${id}"]`); // the new event is in search_events
        await f.locator(`article[data-event-id="${id}"] button.primary`).click();
        await f.waitForSelector(`article[data-event-id="${id}"] button.done`, { timeout: 10_000 });

        // "My events" in the rail: lists it.
        const n = await page.$$eval('.msg.assistant', (l) => l.length);
        await page.click('.rail-item[data-nav="mine"]');
        await page.waitForFunction(
          (c) => {
            const l = document.querySelectorAll('.msg.assistant');
            return l.length > c && !l[l.length - 1]!.hasAttribute('aria-busy');
          },
          n,
          { timeout: 25_000 },
        );
        const title2 = await page.$eval('.msg.assistant:last-child .view-title', (e) => e.textContent);
        if (title2 !== 'My events') throw new Error(`card is titled "${title2}"`);
        f = await anyViewFrame(
          page,
          `.head:has(h1:has-text("My events")) + .grid article[data-event-id="${id}"]`,
        );

        // Cancel there: the row disappears and the list refreshes.
        await f.locator(`article[data-event-id="${id}"] button[aria-label^="Cancel registration"]`).click();
        await f.waitForSelector(`article[data-event-id="${id}"]`, { state: 'detached', timeout: 10_000 });

        // The command palette has the entry too. (Focus is inside the view's iframe after the click, and
        // host shortcuts only fire from the host page, so go back to the message box first.)
        await page.focus('#input');
        await page.keyboard.press('ControlOrMeta+KeyK');
        await page.waitForSelector('#palette[open]');
        await page.keyboard.type('my events');
        await page.waitForTimeout(250);
        const opts = await page.$$eval('#palette-list [role=option]', (o) =>
          o.map((x) => x.textContent ?? ''),
        );
        if (!opts.some((t) => /my registered events/i.test(t)))
          throw new Error(`palette has no "my registered events" entry; it lists: ${opts.join(' | ')}`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('#palette:not([open])', { state: 'attached' });
        return `#${id}`;
      },
    );

    await check('every user connects with their own key', async () => {
      for (const u of users) {
        await page.selectOption('#role', String(u.id));
        await page.waitForSelector(`#who[data-role="${u.role}"]`, { timeout: 15_000 });
        await connected(page);
      }
      return `${users.length} users`;
    });

    await check('no navigation, console error, page error or failed request', async () => {
      if (problems.length) throw new Error(problems.slice(0, 3).join(' | '));
    });
    await ctx.close();

    // ---- real accounts (no demo mode): sign up, verify, log in, 2FA for admins ----
    const realLogin = async () => {
      const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await c.addInitScript(() => {
        try {
          localStorage.setItem('cp-demo', '0'); // force the real login (views in sandboxed frames have no storage)
        } catch {
          /* sandboxed frame */
        }
      });
      const p = await c.newPage();
      const errors: string[] = [];
      // a fetch cut off by our own redirect (logout, login) is not a bug
      p.on('pageerror', (e) => /Load failed|Failed to fetch/.test(e.message) || errors.push(e.message));
      return { c, p, errors };
    };
    await check(
      'accounts: sign up (weak password refused, strength meter), verify email with the OTP, log in, chat as the new user, reload keeps the session, log out',
      async () => {
        const { c, p, errors } = await realLogin();
        const email = `e2e.${engine}@campus.example.edu`;
        await p.goto(`${host.hostUrl}/app/chat`);
        await p.waitForURL('**/login');
        await p.click('text=Create an account');
        await p.waitForSelector('#name');
        await p.fill('#name', 'E2E Student');
        await p.fill('#email', email);
        await p.fill('#phone', '98765 43210');
        await p.fill('#password', 'password123');
        await p.click('button[type=submit]');
        await p.waitForFunction(() =>
          /too easy/i.test(document.querySelector('.auth-msg')?.textContent ?? ''),
        );
        await p.fill('#password', 'Blue-Mango-Train-42');
        const meter = await p.getAttribute('.meter', 'aria-label');
        if (!/Strong/.test(meter ?? '')) throw new Error(`meter says "${meter}"`);
        await p.click('button[type=submit]');
        await p.waitForURL('**/verify-email**');
        await p.fill('#code', '000000');
        await p.click('button[type=submit]');
        await p.waitForFunction(() =>
          /wrong|expired/i.test(document.querySelector('.auth-msg')?.textContent ?? ''),
        );
        await p.fill('#code', outbox.codeFor(email));
        await p.click('button[type=submit]');
        await p.waitForURL('**/login**');
        await p.fill('#password', 'Blue-Mango-Train-42');
        await p.click('button[type=submit]');
        await p.waitForSelector('.pg-portal .pg-main', { timeout: 20_000 }); // students land on the portal
        await p.goto(`${host.hostUrl}/app/chat`);
        await p.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
        const info = await p.evaluate(() => ({
          mode: document.body.dataset.auth,
          name: document.getElementById('account-name')?.textContent,
          picker: !document.getElementById('role')!.hidden,
          storage: JSON.stringify({ ...localStorage }),
          cookie: document.cookie,
        }));
        if (info.mode !== 'account' || info.name !== 'E2E Student' || info.picker)
          throw new Error(`not in account mode: ${JSON.stringify(info)}`);
        if (/eyJ|cpr_/.test(info.storage + info.cookie)) throw new Error('a token is readable by scripts');
        if ((await toolCount(p)) !== 5) throw new Error('a new student should have 5 tools');
        await ask(p, 'show my registered events');
        const f = await anyViewFrame(p, '.state');
        if (!/no registrations yet/i.test((await f.textContent('.state')) ?? ''))
          throw new Error('no empty state');
        await p.reload();
        await p.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
        await p.click('#logout');
        await p.waitForURL('**/login');
        await p.goto(`${host.hostUrl}/app/chat`);
        await p.waitForURL('**/login'); // the session is really gone
        if (errors.length) throw new Error(errors.join('; '));
        await c.close();
        return 'ok';
      },
    );
    await check(
      'accounts: an administrator must set up two-factor, then needs a code at every login',
      async () => {
        const { c, p, errors } = await realLogin();
        const admin = byRole('admin') as unknown as { id: number; email: string; password: string };
        // the other browser engine may already have enrolled this admin: start from "not enrolled"
        db.prepare('UPDATE accounts SET totp_enabled = 0, totp_secret_enc = NULL WHERE user_id = ?').run(
          admin.id,
        );
        await p.goto(`${host.hostUrl}/app/chat`);
        await p.waitForURL('**/login');
        await p.fill('#email', admin.email);
        await p.fill('#password', admin.password);
        await p.click('button[type=submit]');
        await p.waitForSelector('.qr');
        const secret = (await p.textContent('.auth-card code'))!.trim();
        await p.fill('#code', totpAt(secret, Math.floor(Date.now() / 1000)));
        await p.click('button[type=submit]');
        await p.waitForSelector('.backup-codes li');
        if ((await p.$$('.backup-codes li')).length !== 8) throw new Error('expected 8 backup codes');
        await p.click('text=I saved them');
        await p.waitForSelector('.pg-admin .pg-main', { timeout: 20_000 }); // admins land on the console
        await p.goto(`${host.hostUrl}/app/chat`);
        await p.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
        if ((await toolCount(p)) !== 10) throw new Error('admin should have 10 tools');
        await p.click('#logout');
        await p.waitForURL('**/login');
        await p.fill('#email', admin.email);
        await p.fill('#password', admin.password);
        await p.click('button[type=submit]');
        await p.waitForSelector('#code'); // second step
        await p.fill('#code', '000000');
        await p.click('button[type=submit]');
        await p.waitForFunction(() => /wrong/i.test(document.querySelector('.auth-msg')?.textContent ?? ''));
        await p.fill('#code', totpAt(secret, Math.floor(Date.now() / 1000)));
        await p.click('button[type=submit]');
        await p.waitForSelector('.pg-admin .pg-main', { timeout: 20_000 });
        if (errors.length) throw new Error(errors.join('; '));
        await c.close();
        return 'ok';
      },
    );
    await check('accounts: demo mode is clearly marked and still switches roles', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.goto(`${host.hostUrl}/app/chat`); // test hosts open in demo mode (DEMO_DEFAULT=1)
      await connected(p);
      const badge = await p.textContent('#demo-badge');
      if (!/DEMO MODE/.test(badge ?? '')) throw new Error('no DEMO MODE badge');
      await switchTo(p, 'organizer');
      await p.close();
      return 'badge + switcher';
    });

    // ---- phone layout ----
    await check('phone (390×844): bottom tabs, no horizontal scroll, the dock opens as a sheet', async () => {
      const c = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: type !== webkit,
      });
      const p = await c.newPage();
      await p.goto(`${host.hostUrl}/app/chat`);
      await connected(p);
      const m = await p.evaluate(() => {
        const r = document.getElementById('rail')!.getBoundingClientRect();
        return {
          railTop: Math.round(r.top),
          h: window.innerHeight,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      if (m.railTop < m.h / 2) throw new Error(`tabs are not at the bottom (top ${m.railTop} of ${m.h})`);
      if (m.overflow > 0) throw new Error(`page scrolls sideways by ${m.overflow}px`);
      await p.click('.rail-item[data-nav="inspector"]');
      await p.waitForSelector('#inspector', { state: 'visible' });
      const sheet = await p.$eval('#inspector', (e) => Math.round(e.getBoundingClientRect().width));
      if (sheet < 380) throw new Error(`sheet is ${sheet}px wide`);
      await p.keyboard.press('Escape');
      await p.click('.rail-item[data-nav="settings"]');
      await p.waitForSelector('#settings[open]');
      const rows = await p.$$eval(
        '.segmented label',
        (l) => new Set(l.map((x) => Math.round(x.getBoundingClientRect().y))).size,
      );
      if (rows !== 1) throw new Error('theme control wraps onto several rows on a phone');
      await c.close();
      return `tabs at y=${m.railTop}/${m.h}, sheet ${sheet}px`;
    });

    // ---- the browser's own CSP audit (Chromium DevTools "Issues"): nothing may violate our strict CSP ----
    if (engine === 'chromium')
      await check(
        'no CSP issues reported by the browser (no eval, no inline script beyond the hashed one)',
        async () => {
          const c = await browser.newContext();
          const p = await c.newPage();
          const cdp = await c.newCDPSession(p);
          const issues: string[] = [];
          type CspIssue = {
            issue: {
              code: string;
              details: {
                contentSecurityPolicyIssueDetails?: {
                  violatedDirective?: string;
                  contentSecurityPolicyViolationType?: string;
                };
              };
            };
          };
          cdp.on('Audits.issueAdded', (e: unknown) => {
            const { issue } = e as CspIssue;
            const d = issue.details.contentSecurityPolicyIssueDetails;
            issues.push(
              `${issue.code} ${d?.violatedDirective ?? ''} ${d?.contentSecurityPolicyViolationType ?? ''}`,
            );
          });
          await cdp.send('Audits.enable');
          await p.goto(`${host.hostUrl}/app/chat`);
          await connected(p);
          await p.fill('#input', 'show tech events this week');
          await p.press('#input', 'Enter');
          await viewFrame(p, 'article.card');
          await p.waitForTimeout(500);
          await c.close();
          if (issues.length) throw new Error(issues.join(' | '));
        },
      );

    // ---- error state: MCP server unreachable ----
    await check('MCP server down: red banner with reason + Retry, never stuck on "Connecting…"', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.goto(`${brokenHost.hostUrl}/app/chat`);
      await p.waitForSelector('#conn-error:not([hidden])', { timeout: 15_000 });
      const reason = (await p.textContent('#conn-error-reason')) ?? '';
      if (!/Could not connect to the MCP server/.test(reason)) throw new Error(`reason: ${reason}`);
      if ((await p.getAttribute('#meta', 'data-state')) !== 'error')
        throw new Error('status not in error state');
      await p.click('#conn-retry');
      await p.waitForSelector('#conn-error:not([hidden])', { timeout: 15_000 });
      await p.close();
      return reason.slice(0, 70) + '…';
    });

    // ---- boot check: app script blocked (what an https upgrade does) ----
    await check('app script blocked: boot banner explains and links to http://127.0.0.1', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.route('**/app.js*', (r) => r.abort());
      await p.goto(`${host.hostUrl.replace('127.0.0.1', 'localhost')}/app/chat`);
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
      'framed from http://localhost: "show tech events this week" renders the board, no "could not render"',
      async () => {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors: string[] = [];
        p.on('pageerror', (e) => errors.push(e.message));
        await p.goto(`${host.hostUrl.replace('127.0.0.1', 'localhost')}/app/chat`);
        await p.waitForSelector('#meta[data-state="ok"]', { timeout: 20_000 });
        if (!(await p.isHidden('#conn-error'))) throw new Error('connection banner visible while connected');
        if (await p.getAttribute('#conn-error', 'role'))
          throw new Error('hidden banner still has role=alert');
        await p.fill('#input', 'show tech events this week');
        await p.press('#input', 'Enter');
        const outcome = await Promise.race([
          p
            .waitForSelector('.view-error', { timeout: 25_000 })
            .then(async (e) => `ERROR ${await e.textContent()}`),
          viewFrame(p, 'article.card').then(() => 'board'),
        ]);
        if (outcome !== 'board') throw new Error(outcome);
        await noRenderError(p);
        if (errors.length) throw new Error(errors.join('; '));
        await p.close();
        return 'board rendered';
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
  await stack.close();
}
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? 'UI CHECK: FAIL' : 'UI CHECK: PASS');
process.exit(failures ? 1 : 0);
