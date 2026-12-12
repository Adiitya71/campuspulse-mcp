import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createProviders } from '../../server/src/accounts/providers.js';
import { AccountService } from '../../server/src/accounts/service.js';
import { loadConfig } from '../../server/src/config.js';
import { createHttpApp } from '../../server/src/http/app.js';
import { makeEnv } from '../helpers.js';

/**
 * Real email delivery through Mailpit: sign up, read the message from Mailpit's API, extract the code,
 * verify the email and log in. Skipped (with a message) when Mailpit is not running: `npm run mail:up`.
 */
const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
const up = await fetch(`${MAILPIT}/api/v1/info`, { signal: AbortSignal.timeout(1500) })
  .then((r) => r.ok)
  .catch(() => false);
if (!up)
  console.warn(
    `\n⚠ Mailpit tests SKIPPED: no Mailpit at ${MAILPIT}. Start it with \`npm run mail:up\` (needs Docker).\n`,
  );

async function waitForMessage(to: string): Promise<{ Text: string; HTML: string; Subject: string }> {
  for (let i = 0; i < 40; i++) {
    const found = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('to:' + to)}`)
    ).json()) as {
      messages?: Array<{ ID: string }>;
    };
    if (found.messages?.length)
      return (await (await fetch(`${MAILPIT}/api/v1/message/${found.messages[0]!.ID}`)).json()) as never;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`no email for ${to} reached Mailpit`);
}

describe.skipIf(!up)('email through Mailpit (SMTP)', () => {
  it('sign up -> code arrives in the inbox -> verify -> log in', async () => {
    const env = makeEnv();
    const config = loadConfig({
      DATABASE_PATH: ':memory:',
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1025',
      SMTP_SECURE: 'false',
      AUTH_RATE_LIMIT_PER_MINUTE: '3000',
    } as NodeJS.ProcessEnv);
    const accounts = new AccountService(env.deps.repos, config.auth, createProviders(config.auth));
    const app = createHttpApp({ ...env.deps, accounts });
    const email = `mailpit.${Date.now()}@campus.example.edu`;
    const origin = 'http://localhost:5173';

    const su = await request(app).post('/auth/signup').set('Origin', origin).send({
      name: 'Mailpit Tester',
      email,
      phone: '9876543210',
      password: 'Blue-Mango-Train-42',
    });
    expect(su.status).toBe(202);

    const msg = await waitForMessage(email);
    const code = /\b(\d{6})\b/.exec(msg.Text)?.[1];
    expect(code, msg.Text).toBeDefined();
    expect(msg.Text).toMatch(/expires in 10 minutes/);
    expect(msg.Text).toMatch(/did not sign up/);
    expect(msg.HTML).toContain('font-size:38px'); // large code in the HTML version
    expect(msg.HTML).toContain(code!);

    expect(
      (await request(app).post('/auth/verify-email').set('Origin', origin).send({ email, code })).status,
    ).toBe(200);
    const login = await request(app)
      .post('/auth/login')
      .set('Origin', origin)
      .send({ email, password: 'Blue-Mango-Train-42' });
    expect(login.status).toBe(200);
    expect(login.body.access_token).toBeTruthy();
  });
});
