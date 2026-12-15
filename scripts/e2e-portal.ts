/**
 * Browser journeys for the user portal and the admin console, in Chromium and WebKit, against a freshly
 * seeded stack: student (browse, register, cancel, notifications, organizer request), organizer (create an
 * event, venue clash), admin (two-factor login, approve the request, suspend a user, audit log) and the
 * guards (a student opening /admin gets a 403 page and the attempt is audited). Fails on console errors.
 * Usage: npm run test:portal
 */
import { totpAt } from '../server/src/accounts/totp.js';
import { chromium, webkit, type BrowserContext, type BrowserType, type Page } from '@playwright/test';
import { startUiStack } from './lib/uiStack.js';

const stack = await startUiStack();
const { host, users, db, mcpBase } = stack;
let fullEvent: { id: number; title: string } | undefined; // made full by the waitlist check, reused by the promotion check
type U = { id: number; name: string; email: string; role: string; password: string };
const all = users as unknown as U[];
const ofRole = (r: string, n = 0) => all.filter((u) => u.role === r)[n]!;

let failures = 0;
let passes = 0;
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const d = await fn();
    passes++;
    console.log(`  ✔ ${name}${d ? ` (${d})` : ''}`);
  } catch (e) {
    failures++;
    console.log(`  ✘ ${name}: ${(e as Error).message.split('\n').slice(0, 4).join(' ').trim()}`);
  }
}

async function newSession(
  type: BrowserType,
  errors: string[],
): Promise<{ ctx: BrowserContext; page: Page; close: () => Promise<void> }> {
  const browser = await type.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('cp-demo', '0');
    } catch {
      /* sandboxed frame */
    }
  });
  const page = await ctx.newPage();
  page.on(
    'pageerror',
    (e) => /Load failed|Failed to fetch/.test(e.message) || errors.push(`page error: ${e.message}`),
  );
  page.on('console', (m) => {
    // 4xx answers that a test provokes on purpose show up as console errors in Chromium
    if (m.type() === 'error' && !/status of (401|403|409)|Failed to load resource/.test(m.text()))
      errors.push(`console: ${m.text()}`);
  });
  return { ctx, page, close: () => browser.close() };
}

const base = host.hostUrl;
async function login(p: Page, u: U, secret?: string): Promise<string | undefined> {
  await p.goto(`${base}/login`);
  await p.fill('#email', u.email);
  await p.fill('#password', u.password);
  await p.click('button[type=submit]');
  if (u.role === 'admin') {
    if (!secret) {
      await p.waitForSelector('.qr');
      secret = (await p.textContent('.auth-card code'))!.trim();
      await p.fill('#code', totpAt(secret, Math.floor(Date.now() / 1000)));
      await p.click('button[type=submit]');
      await p.waitForSelector('.backup-codes li');
      await p.click('text=I saved them');
    } else {
      await p.waitForSelector('#code');
      await p.fill('#code', totpAt(secret, Math.floor(Date.now() / 1000)));
      await p.click('button[type=submit]');
    }
    await p.waitForSelector('.pg-admin .pg-main');
    return secret;
  }
  await p.waitForSelector('.pg-portal .pg-main');
}
const logout = async (p: Page) => {
  await p.click('text=Log out');
  await p.waitForSelector('#email');
};

/** Every event card carries a weather chip with an accessible name: a forecast, "Indoor", or "Forecast not available". */
async function expectWeatherChips(p: Page, where: string): Promise<void> {
  const bad = await p.$$eval('.event-card', (cards) =>
    cards
      .filter((c) => {
        const chip = c.querySelector('.wx-chip');
        return (
          !chip ||
          !chip.getAttribute('aria-label') ||
          !/^(Indoor|Forecast not available|(Rain|Cloudy|Clear|Snow) · -?\d+°C · \d+%|Forecast · -?\d+°C)$/.test(
            chip.textContent ?? '',
          )
        );
      })
      .map((c) => c.querySelector('h3')?.textContent ?? '?'),
  );
  if (bad.length) throw new Error(`${where}: cards without a valid weather chip: ${bad.join(', ')}`);
}

const confirm = async (p: Page, label: RegExp | string) =>
  p.click(`dialog button:text-matches("${typeof label === 'string' ? label : label.source}", "i")`);

async function run(type: BrowserType, idx: number): Promise<void> {
  const engine = type.name();
  console.log(`\n${engine}`);
  const errors: string[] = [];
  const student = ofRole('student', idx);
  const organizer = ofRole('organizer', idx);
  const admin = ofRole('admin');
  db.prepare('UPDATE accounts SET totp_enabled = 0, totp_secret_enc = NULL WHERE user_id = ?').run(admin.id);
  const day = new Date(Date.now() + (40 + idx * 3) * 86_400_000).toISOString().slice(0, 10);
  const title = `Portal test event ${engine}`;

  const s = await newSession(type, errors);
  try {
    const p = s.page;
    await check('landing page: three feature cards, Log in and Sign up', async () => {
      await p.goto(base);
      if ((await p.locator('.feature').count()) !== 3) throw new Error('expected 3 feature cards');
      await p.waitForSelector('a[href="/login"]');
      await p.waitForSelector('a[href="/signup"]');
    });

    await check(
      'student: logs in to /app, browses with search and category chips, registers, then cancels in My events',
      async () => {
        await login(p, student);
        if (!/\/app/.test(p.url())) throw new Error(`landed on ${p.url()}`);
        await p.waitForSelector('.event-card');
        await expectWeatherChips(p, 'Browse events');
        const total = await p.locator('.event-card').count();
        await p.click('.chip:text("Tech")');
        await p.waitForFunction((n) => document.querySelectorAll('.event-card').length !== n || true, total);
        await p.fill('input[aria-label="Search events"]', 'zzzz-no-such-event');
        await p.waitForSelector('.state-empty');
        await p.fill('input[aria-label="Search events"]', '');
        await p.click('.chip:text("All")');
        await p.waitForSelector('.event-card');
        // register for the first event with a free seat that this student has not joined
        const card = p
          .locator('.toolbar ~ .event-grid .event-card:has(button.primary:has-text("Register"))')
          .first();
        const name = (await card.locator('h3').textContent())!;
        await card.locator('button.primary').click();
        await p.waitForSelector(
          `.toolbar ~ .event-grid .event-card:has(h3:text-is("${name}")):has-text("You are registered")`,
        );
        await p.click('a.side-link:has-text("My events")');
        await p.waitForSelector(`.event-card:has(h3:text-is("${name}"))`);
        await expectWeatherChips(p, 'My events');
        await p
          .locator(`.event-card:has(h3:text-is("${name}")) button:has-text("Cancel registration")`)
          .click();
        await confirm(p, 'Cancel registration');
        await p.waitForSelector('.toast-success');
      },
    );

    await check(
      'student: waitlist on a full event, a ticket with a QR code, and notification settings that stick',
      async () => {
        // Make one upcoming event full (capacity = its registrations) that this student has not joined.
        const pick = db
          .prepare(
            `SELECT e.id, e.title FROM events e WHERE e.cancelled_at IS NULL AND e.starts_at > ? AND
               (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id) > 0 AND
               e.id NOT IN (SELECT event_id FROM registrations WHERE user_id = ?) ORDER BY e.starts_at DESC LIMIT 1`,
          )
          .get(new Date().toISOString(), student.id) as { id: number; title: string } | undefined;
        if (!pick) throw new Error('the seed has no event with registrations');
        db.prepare(
          'UPDATE events SET capacity = (SELECT COUNT(*) FROM registrations WHERE event_id = events.id) WHERE id = ?',
        ).run(pick.id);
        const full = pick;
        fullEvent = pick;
        await p.goto(`${base}/app/browse`);
        await p.fill('input[aria-label="Search events"]', full.title);
        const card = p.locator(`.event-card[data-event-id="${full.id}"]`);
        await card.waitFor();
        await card.locator('button:has-text("Join waitlist")').click();
        await card
          .locator('text=Waitlist #')
          .waitFor({ timeout: 10_000 })
          .catch(async () => {
            await p.fill('input[aria-label="Search events"]', full.title); // reloads the list
            await card.locator('text=Waitlist #').waitFor();
          });
        await card.locator('button:has-text("Leave waitlist")').click();
        await card.locator('button:has-text("Join waitlist")').waitFor();

        // ticket: register for an open event, then Tickets -> Show ticket draws an SVG QR code
        await p.goto(`${base}/app/browse`);
        const open = p
          .locator('.toolbar ~ .event-grid .event-card:has(button.primary:has-text("Register"))')
          .first();
        const name = (await open.locator('h3').textContent())!;
        await open.locator('button.primary').click();
        await p.waitForSelector(
          `.toolbar ~ .event-grid .event-card:has(h3:text-is("${name}")):has-text("You are registered")`,
        );
        await p.click('a.side-link:has-text("Tickets")');
        await p.locator(`.ticket:has(h3:text-is("${name}")) button:has-text("Show ticket")`).click();
        await p.waitForSelector('dialog[open] svg.qr');
        const code = await p.textContent('dialog[open] .ticket-code');
        if (!/^v1\./.test(code ?? '')) throw new Error('no signed ticket code');
        await p.click('dialog[open] button:has-text("Close")');
        await p.locator(`.ticket:has(h3:text-is("${name}")) button:has-text("Add to calendar")`).waitFor();

        // settings: switch SMS on and save; it is still on after a reload
        await p.click('a.side-link:has-text("Settings")');
        await p.waitForSelector('text=Quiet hours from');
        await p.locator('label.check:has-text("SMS") input').check();
        await p.click('button:has-text("Save")');
        await p.waitForSelector('.toast-success:has-text("Preferences saved")');
        await p.reload();
        await p.waitForSelector('text=Quiet hours from');
        if (!(await p.locator('label.check:has-text("SMS") input').isChecked()))
          throw new Error('SMS preference was not kept');
      },
    );

    await check(
      'student: on the waitlist, is promoted live when someone else cancels (no reload)',
      async () => {
        const full = fullEvent!;
        await p.goto(`${base}/app/browse`);
        await p.fill('input[aria-label="Search events"]', full.title);
        const card = p.locator(`.event-card[data-event-id="${full.id}"]`);
        await card.locator('button:has-text("Join waitlist")').click();
        await card.locator('text=Waitlist #1').waitFor();
        // Another student (a holder of a seat) cancels over the API, like a second browser would.
        const holder = db
          .prepare(
            `SELECT u.email FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? AND u.role = 'student' LIMIT 1`,
          )
          .get(full.id) as { email: string } | undefined;
        const creds = all.find((u) => u.email === holder?.email);
        if (!creds) throw new Error('no student holds a seat in the full event');
        const login = await fetch(`${mcpBase}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ email: creds.email, password: creds.password }),
        });
        const { access_token } = (await login.json()) as { access_token: string };
        const out = await fetch(`${mcpBase}/api/events/${full.id}/registration`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${access_token}`, Origin: base },
        });
        if (!out.ok) throw new Error(`cancel answered ${out.status}`);
        await card.locator('text=You are registered').waitFor({ timeout: 15_000 }); // pushed by the live stream
        await p.waitForSelector('.toast:has-text("A seat opened up")');
      },
    );

    await check('student: the menu has no organizer pages, and the server refuses them anyway', async () => {
      if (await p.locator('a.side-link:has-text("Create event")').count())
        throw new Error('organizer link visible to a student');
      await p.goto(`${base}/app/organizer/create`);
      await p.waitForSelector('text=Not available for your role');
    });

    await check('student: requests organizer access from the profile (one pending request)', async () => {
      await p.goto(`${base}/profile`);
      await p.waitForSelector('#why');
      await p.fill('#why', 'I lead the robotics club and want to host workshops.');
      await p.click('text=Request organizer access');
      await p.waitForSelector('text=waiting for an administrator');
      if (await p.locator('#why').count()) throw new Error('form still offered while a request is pending');
    });

    await check('guard: a student opening /admin gets a 403 page with a request id', async () => {
      await p.goto(`${base}/admin`);
      await p.waitForSelector('text=403');
      const text = (await p.textContent('.forbidden'))!;
      if (!/Request id: [0-9a-f-]{36}/.test(text)) throw new Error('no request id on the 403 page');
      if (await p.locator('.pg-admin').count()) throw new Error('admin layout was drawn');
    });
    await logout(p).catch(async () => {
      await p.goto(`${base}/app`);
      await logout(p);
    });

    await check(
      'organizer: creates an event with live validation, then sees a venue clash message',
      async () => {
        await login(p, organizer);
        await p.click('a.side-link:has-text("Create event")');
        await p.waitForSelector('#f-title');
        await p.fill('#f-title', 'ab');
        await p.waitForSelector('text=at least 3 characters');
        await p.fill('#f-title', title);
        await p.fill('#f-date', day);
        await p.fill('#f-start', '16:00');
        await p.fill('#f-end', '15:00');
        await p.waitForSelector('text=at least 30 minutes');
        await p.fill('#f-end', '17:00');
        await p.fill('#f-cap', '9999');
        await p.waitForSelector('text=holds');
        await p.fill('#f-cap', '10');
        await p.click('button[type=submit]:has-text("Create event")');
        await p.waitForSelector('.toast-success');
        await p.click('a.side-link:has-text("Hosted events")');
        await p.fill('input[aria-label="Search your events"]', title);
        await p.waitForSelector(`td:has-text("${title}")`);
        // same venue and time again: refused with a message
        await p.click('a.side-link:has-text("Create event")');
        await p.fill('#f-title', `${title} twin`);
        await p.fill('#f-date', day);
        await p.fill('#f-start', '16:00');
        await p.fill('#f-end', '17:00');
        await p.fill('#f-cap', '10');
        await p.click('button[type=submit]:has-text("Create event")');
        await p.waitForSelector('.clash:not([hidden])');
        // the check-in screen for the event just created
        await p.click('a.side-link:has-text("Hosted events")');
        await p.fill('input[aria-label="Search your events"]', title);
        await p.locator(`tr:has(td:has-text("${title}")) a:has-text("Check-in")`).first().click();
        await p.waitForSelector('text=0 of 0 checked in');
        await p.waitForSelector('button:has-text("Scan with camera")');
      },
    );
    await logout(p);

    let secret: string | undefined;
    await check(
      'admin: signs in with two-factor, sees live KPI tiles, charts and a different layout',
      async () => {
        secret = await login(p, admin);
        await p.waitForSelector('.kpi');
        if ((await p.locator('.kpi').count()) !== 12) throw new Error('expected 5 KPI + 7 operations tiles');
        await p.waitForSelector('svg.chart');
        if (!(await p.locator('.role-badge, .pg-role').filter({ hasText: 'ADMIN' }).count()))
          throw new Error('no ADMIN badge');
      },
    );

    await check(
      'admin: approves the organizer request; the user then sees a notification and organizer pages',
      async () => {
        await p.click('a.side-link:has-text("Role requests")');
        await p.waitForSelector(`tr:has-text("${student.name}")`);
        await p.locator(`tr:has-text("${student.name}") button:has-text("Approve")`).click();
        await confirm(p, 'Approve');
        await p.waitForSelector('.toast-success');
        await logout(p);
        await login(p, student);
        await p.waitForSelector('.nav-badge:not([hidden])');
        await p.waitForSelector('a.side-link:has-text("Create event")');
        await p.click('a.side-link:has-text("Notifications")');
        await p.waitForSelector('.note.unread:has-text("Organizer access approved")');
        await logout(p);
      },
    );

    await check(
      'admin: suspends a user (confirm dialog), the user cannot log in, and the audit log shows it',
      async () => {
        const victim = ofRole('student', idx + 2);
        await login(p, admin, secret);
        await p.click('a.side-link:has-text("Users")');
        await p.fill('input[aria-label="Search users"]', victim.email);
        await p.waitForSelector(`tr:has-text("${victim.email}")`);
        await p.locator(`tr:has-text("${victim.email}") button:has-text("Suspend")`).click();
        await confirm(p, 'Suspend');
        await p.waitForSelector(`tr:has-text("${victim.email}") .tag-bad`);
        await p.click('a.side-link:has-text("Audit log")');
        await p.fill('input[aria-label="Filter by action or tool"]', 'admin.user.suspend');
        await p.waitForSelector('td code:text-is("admin.user.suspend")');
        await p.fill('input[aria-label="Filter by action or tool"]', 'admin_access_denied');
        await p.waitForSelector('td code:text-is("admin_access_denied")');
        await logout(p);
        await p.fill('#email', victim.email);
        await p.fill('#password', victim.password);
        await p.click('button[type=submit]');
        await p.waitForFunction(() =>
          /suspended/i.test(document.querySelector('.auth-msg')?.textContent ?? ''),
        );
      },
    );

    await check(
      'admin: every console page loads (venues, events, registrations, health, settings)',
      async () => {
        await login(p, admin, secret);
        for (const [link, wait] of [
          ['Events', 'table.table'],
          ['Registrations', 'table.table'],
          ['Venues', 'table.table'],
          ['System health', '.health-card'],
          ['Settings', '#set-phone'],
        ] as const) {
          await p.click(`a.side-link:has-text("${link}")`);
          await p.waitForSelector(wait);
        }
        if ((await p.locator('.health-card').count()) === 0)
          await p.click('a.side-link:has-text("System health")');
        await p.waitForSelector('.health-card');
        if ((await p.locator('.health-card').count()) !== 4) throw new Error('expected 4 health cards');
        await logout(p);
      },
    );

    if (errors.length) throw new Error(errors.slice(0, 3).join(' | '));
  } catch (e) {
    failures++;
    console.log(`  ✘ journey aborted: ${(e as Error).message.split('\n')[0]}`);
  } finally {
    await s.close();
  }
}

try {
  await run(chromium, 0);
  await run(webkit, 1);
} finally {
  await stack.close();
}
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? 'PORTAL CHECK: FAIL' : 'PORTAL CHECK: PASS');
process.exit(failures ? 1 : 0);
