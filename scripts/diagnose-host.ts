/**
 * Diagnoses a RUNNING host in Chromium and WebKit: prints every console message, failed request,
 * request that never finished, navigation, and the response headers of the page and its assets.
 * Usage: npm run diagnose -- [url]   (default http://localhost:5173)
 */
import { chromium, webkit, type BrowserType } from '@playwright/test';

const url = process.argv[2] ?? `http://localhost:${process.env.HOST_PORT ?? 5173}`;

async function probe(type: BrowserType): Promise<void> {
  console.log(`\n===== ${type.name()} → ${url}`);
  const browser = await type.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pending = new Map<string, string>();
  page.on('request', (r) => pending.set(r.url() + '#' + r.method(), r.url()));
  page.on('requestfinished', (r) => pending.delete(r.url() + '#' + r.method()));
  page.on('requestfailed', (r) => {
    pending.delete(r.url() + '#' + r.method());
    console.log(`  FAILED   ${r.method()} ${r.url()}  (${r.failure()?.errorText})`);
  });
  page.on('response', (r) => {
    const ct = r.headers()['content-type'] ?? '';
    const csp = r.headers()['content-security-policy'] ?? '';
    console.log(
      `  ${r.status()}      ${r.url()}  [${ct}]${/upgrade-insecure/.test(csp) ? '  CSP:upgrade-insecure-requests' : ''}${r.headers()['strict-transport-security'] ? '  HSTS' : ''}`,
    );
  });
  page.on('console', (m) => console.log(`  console.${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => console.log(`  PAGEERROR ${e.message}`));
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) console.log(`  NAVIGATED ${f.url()}`);
  });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 15_000 });
    await page.waitForTimeout(4000);
    const s = await page.evaluate(() => ({
      status: document.querySelector('#meta')?.textContent?.trim(),
      options: [...document.querySelectorAll('#role option')].map((o) => o.textContent),
      sheets: [...document.styleSheets].map(
        (x) =>
          `${x.href} (${(() => {
            try {
              return x.cssRules.length;
            } catch {
              return '?';
            }
          })()} rules)`,
      ),
      font: getComputedStyle(document.body).fontFamily,
    }));
    console.log('  STATE', JSON.stringify(s));
  } catch (e) {
    console.log(`  GOTO ERROR ${(e as Error).message.split('\n')[0]}`);
  }
  for (const u of pending.values()) if (!u.includes('/api/inspector')) console.log(`  PENDING  ${u}`);
  await browser.close();
}

await probe(chromium);
await probe(webkit);
