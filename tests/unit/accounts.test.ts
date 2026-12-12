import { describe, expect, it } from 'vitest';
import { ISSUER, AUDIENCE, signJwt, verifyJwt, type JwtClaims } from '../../server/src/accounts/jwt.js';
import { subkey } from '../../server/src/accounts/crypto.js';
import {
  OtpCooldown,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  OtpService,
} from '../../server/src/accounts/otp.js';
import {
  hashPassword,
  passwordProblem,
  passwordScore,
  verifyPassword,
} from '../../server/src/accounts/passwords.js';
import { AccountStore } from '../../server/src/accounts/store.js';
import { normalizePhone } from '../../server/src/accounts/service.js';
import {
  base32decode,
  decryptSecret,
  encryptSecret,
  totpAt,
  verifyTotp,
} from '../../server/src/accounts/totp.js';
import { makeEnv } from '../helpers.js';

describe('passwords (argon2id)', () => {
  it('hashes as a PHC argon2id string, salted, and verifies only the right password', async () => {
    const a = await hashPassword('Correct-Horse-9');
    const b = await hashPassword('Correct-Horse-9');
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b); // random salt
    expect(a).not.toContain('Correct-Horse-9');
    expect(await verifyPassword('Correct-Horse-9', a)).toBe(true);
    expect(await verifyPassword('correct-horse-9', a)).toBe(false);
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
  });
  it('enforces the policy: min 10 chars, no common passwords, no email name', () => {
    expect(passwordProblem('short1!')).toMatch(/at least 10/);
    expect(passwordProblem('password123')).toMatch(/Too easy/);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/Too easy/);
    expect(passwordProblem('riya.sharma-2026!', { email: 'riya.sharma@campus.edu' })).toMatch(/email name/);
    expect(passwordProblem('Blue-Mango-Train-42')).toBeUndefined();
  });
  it('scores strength from 0 to 4 for the sign-up meter', () => {
    expect(passwordScore('password123')).toBe(0);
    expect(passwordScore('abcdefghij')).toBeLessThan(passwordScore('Blue-Mango-Train-42'));
    expect(passwordScore('Blue-Mango-Train-42')).toBe(4);
  });
});

describe('phone numbers', () => {
  it('normalises Indian mobile numbers and rejects the rest', () => {
    expect(normalizePhone('9876543210')).toBe('+919876543210');
    expect(normalizePhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalizePhone('+1 415 555 0100')).toBeUndefined();
    expect(normalizePhone('1234567890')).toBeUndefined();
  });
});

describe('JWT (HS256)', () => {
  const key = subkey('s'.repeat(40), 'jwt');
  const claims = (o: Partial<JwtClaims> = {}): JwtClaims => ({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: '7',
    typ: 'access',
    iat: 1000,
    exp: 2000,
    jti: 'j',
    ...o,
  });
  it('round-trips and rejects expiry, wrong purpose, wrong key and tampering', () => {
    const t = signJwt(key, claims());
    expect(verifyJwt(key, t, 'access', 1500)?.sub).toBe('7');
    expect(verifyJwt(key, t, 'access', 2000)).toBeUndefined(); // expired
    expect(verifyJwt(key, t, 'mfa', 1500)).toBeUndefined(); // wrong purpose
    expect(verifyJwt(subkey('z'.repeat(40), 'jwt'), t, 'access', 1500)).toBeUndefined();
    const [h, , s] = t.split('.');
    const forged = Buffer.from(JSON.stringify(claims({ sub: '1' }))).toString('base64url');
    expect(verifyJwt(key, `${h}.${forged}.${s}`, 'access', 1500)).toBeUndefined();
  });
  it('rejects alg:none and other algorithms', () => {
    const body = Buffer.from(JSON.stringify(claims())).toString('base64url');
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(verifyJwt(key, `${none}.${body}.`, 'access', 1500)).toBeUndefined();
    const rs = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    expect(verifyJwt(key, `${rs}.${body}.abc`, 'access', 1500)).toBeUndefined();
  });
  it('rejects wrong audience or issuer', () => {
    expect(verifyJwt(key, signJwt(key, claims({ aud: 'other' })), 'access', 1500)).toBeUndefined();
    expect(verifyJwt(key, signJwt(key, claims({ iss: 'evil' })), 'access', 1500)).toBeUndefined();
  });
});

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 appendix B: secret "12345678901234567890", time 59 s -> 94287082 (8 digits) => 287082 (6 digits).
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it('matches the RFC test vectors', () => {
    expect(base32decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, 59)).toBe('287082');
    expect(totpAt(secret, 1111111109)).toBe('081804');
    expect(totpAt(secret, 20000000000)).toBe('353130');
  });
  it('accepts one step of clock drift but not more, and rejects malformed codes', () => {
    const t = 1_700_000_000;
    expect(verifyTotp(secret, totpAt(secret, t), t)).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, t - 30), t)).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, t - 90), t)).toBe(false);
    expect(verifyTotp(secret, '12345', t)).toBe(false);
    expect(verifyTotp(secret, 'abcdef', t)).toBe(false);
  });
  it('stores the secret encrypted (AES-GCM) and detects tampering', () => {
    const key = subkey('k'.repeat(40), 'totp');
    const enc = encryptSecret(key, secret);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(key, enc)).toBe(secret);
    expect(() => decryptSecret(key, enc.slice(0, -2) + 'AA')).toThrow();
  });
});

describe('one-time codes', () => {
  function setup() {
    const env = makeEnv();
    const store = new AccountStore(env.deps.repos.db);
    const otp = new OtpService(store, subkey('o'.repeat(40), 'otp'), () => new Date(env.clock.t));
    const accountId = 1;
    env.deps.repos.db
      .prepare(
        "INSERT INTO accounts (user_id, email, password_hash, created_at, updated_at) VALUES (1,'a@b.co','x','t','t')",
      )
      .run();
    return { env, otp, store, accountId };
  }
  it('accepts the right code once, and stores only a hash', () => {
    const { otp, store, accountId } = setup();
    const code = otp.issue(accountId, 'verify_email');
    expect(code).toMatch(/^\d{6}$/);
    expect(store.latestOtp(accountId, 'verify_email')!.code_hash).not.toContain(code);
    expect(otp.check(accountId, 'verify_email', code)).toBe('ok');
    expect(otp.check(accountId, 'verify_email', code)).toBe('none'); // single use
  });
  it('expires after 10 minutes', () => {
    const { env, otp, accountId } = setup();
    const code = otp.issue(accountId, 'verify_email');
    env.clock.t += OTP_TTL_MS + 1000;
    expect(otp.check(accountId, 'verify_email', code)).toBe('none');
  });
  it('dies after 5 wrong attempts, even if the right code comes next', () => {
    const { otp, accountId } = setup();
    const code = otp.issue(accountId, 'verify_email');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++)
      expect(otp.check(accountId, 'verify_email', wrong)).toBe('wrong');
    expect(otp.check(accountId, 'verify_email', code)).toBe('none');
  });
  it('enforces a resend cooldown and invalidates the previous code', () => {
    const { env, otp, accountId } = setup();
    const first = otp.issue(accountId, 'verify_email');
    expect(() => otp.issue(accountId, 'verify_email')).toThrow(OtpCooldown);
    env.clock.t += OTP_COOLDOWN_MS + 1;
    const second = otp.issue(accountId, 'verify_email');
    if (first !== second) expect(otp.check(accountId, 'verify_email', first)).not.toBe('ok'); // old code is dead
    expect(otp.check(accountId, 'verify_email', second)).toBe('ok');
  });
  it('binds a code to its purpose', () => {
    const { otp, accountId } = setup();
    const code = otp.issue(accountId, 'verify_email');
    expect(otp.check(accountId, 'reset_password', code)).toBe('none');
  });
});

describe('code email template', () => {
  it('has the code large, the expiry time and the ignore line, in text and HTML', async () => {
    const { renderCodeEmail } = await import('../../server/src/accounts/emailTemplate.js');
    const m = renderCodeEmail({
      code: '123456',
      purpose: 'reset your password',
      expiresAt: new Date('2026-12-11T05:00:00Z'),
      timeZone: 'Asia/Kolkata',
      minutes: 10,
    });
    expect(m.subject).toContain('123456');
    expect(m.text).toMatch(/123456/);
    expect(m.text).toMatch(/expires in 10 minutes \(at 10:30/);
    expect(m.text).toMatch(/did not sign up or ask for this, ignore/);
    expect(m.html).toContain('font-size:38px');
    expect(m.html).toContain('reset your password');
  });
  it('describes the active provider for the startup line', async () => {
    const { describeEmail } = await import('../../server/src/accounts/providers.js');
    const { loadConfig } = await import('../../server/src/config.js');
    const d = (e: Record<string, string>) =>
      describeEmail(loadConfig({ DATABASE_PATH: ':memory:', ...e } as NodeJS.ProcessEnv).auth);
    expect(d({ EMAIL_PROVIDER: 'smtp' })).toBe('Email: smtp (Mailpit) inbox at http://127.0.0.1:8025');
    expect(d({ EMAIL_PROVIDER: 'console' })).toMatch(/^Email: console \(DEV ONLY\)/);
    expect(d({ EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' })).toBe(
      'Email: smtp (smtp.example.com:587)',
    );
  });
});
