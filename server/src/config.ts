import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';

/** Splits a comma-separated env var into a trimmed, non-empty list. */
const csv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    );

const EnvSchema = z.object({
  DATABASE_PATH: z.string().default('./data/campuspulse.db'),
  CAMPUS_LAT: z.coerce.number().min(-90).max(90).default(19.033),
  CAMPUS_LON: z.coerce.number().min(-180).max(180).default(73.0297),
  CAMPUS_TIMEZONE: z.string().default('Asia/Kolkata'),
  CAMPUSPULSE_API_KEY: z.string().optional(),
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HTTP_HOST: z.string().default('127.0.0.1'),
  ALLOWED_HOSTS: csv('localhost,127.0.0.1'),
  CORS_ORIGINS: csv('http://localhost:5173,http://127.0.0.1:5173'),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  /** Bearer token for GET /metrics. Unset: only requests from the machine itself may read it. */
  METRICS_TOKEN: z.string().min(16).optional(),
  WEATHER_DISABLED: z
    .string()
    .default('0')
    .transform((v) => v === '1' || v.toLowerCase() === 'true'),
  OPEN_METEO_BASE_URL: z.url().default('https://api.open-meteo.com'),
  // ---- accounts and sessions (M1) ----
  NODE_ENV: z.string().default('development'),
  /** Master secret for JWTs, OTP hashing, CSRF and TOTP encryption (32+ chars). Required in production. */
  AUTH_SECRET: z.string().min(32).optional(),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(7),
  /** auto = Secure cookie only when the public URL is https (browsers refuse Secure cookies on plain http in Safari). */
  COOKIE_SECURE: z.enum(['auto', '0', '1']).default('auto'),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(30),
  DEMO_MODE: z.string().optional(),
  /** Optional allow-list of sign-up email domains, e.g. "campus.example.edu". Empty = any domain. */
  ALLOWED_EMAIL_DOMAINS: csv(''),
  EMAIL_PROVIDER: z.enum(['console', 'smtp']).default('console'),
  EMAIL_FROM: z.string().default('CampusPulse <no-reply@campuspulse.local>'),
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z
    .string()
    .default('0')
    .transform((v) => v === '1' || v.toLowerCase() === 'true'),
  SMS_PROVIDER: z.enum(['console', 'twilio']).default('console'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM: z.string().optional(),
});

export type AuthConfig = {
  production: boolean;
  /** Dev-only: OTPs may be printed to the console and demo mode is on by default. */
  devMode: boolean;
  secret: string;
  /** Campus time zone, used to print code expiry times in emails. */
  timezone: string;
  accessTtlSeconds: number;
  refreshTtlDays: number;
  cookieSecure: boolean;
  rateLimitPerMinute: number;
  demoMode: boolean;
  emailDomains: string[];
  email: {
    provider: 'console' | 'smtp';
    from: string;
    smtp: { host: string; port: number; user?: string; pass?: string; secure: boolean };
  };
  sms: { provider: 'console' | 'twilio'; sid?: string; token?: string; from?: string };
};

/**
 * AUTH_SECRET from the environment. In development a random one is generated once and kept in
 * data/.auth-secret (gitignored) so sessions survive restarts; production refuses to start without it.
 */
function resolveSecret(e: z.infer<typeof EnvSchema>, databasePath: string): string {
  if (e.AUTH_SECRET) return e.AUTH_SECRET;
  if (e.NODE_ENV === 'production') throw new Error('AUTH_SECRET is required in production (32+ characters).');
  if (databasePath === ':memory:') return crypto.randomBytes(32).toString('hex');
  const file = path.join(path.dirname(databasePath), '.auth-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const fresh = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, fresh + '\n', { mode: 0o600 });
    return fresh;
  }
}

export type AppConfig = {
  databasePath: string;
  campus: { lat: number; lon: number; timezone: string };
  stdioApiKey: string | undefined;
  http: {
    port: number;
    host: string;
    allowedHosts: string[];
    corsOrigins: string[];
    rateLimitPerMinute: number;
    metricsToken: string | undefined;
  };
  weather: { disabled: boolean; baseUrl: string };
  auth: AuthConfig;
};

/** Reads and validates configuration from environment variables (fails fast on bad values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const e = EnvSchema.parse(env);
  const databasePath = e.DATABASE_PATH === ':memory:' ? ':memory:' : path.resolve(e.DATABASE_PATH);
  return {
    databasePath,
    campus: { lat: e.CAMPUS_LAT, lon: e.CAMPUS_LON, timezone: e.CAMPUS_TIMEZONE },
    stdioApiKey: e.CAMPUSPULSE_API_KEY || undefined,
    http: {
      port: e.HTTP_PORT,
      host: e.HTTP_HOST,
      allowedHosts: e.ALLOWED_HOSTS,
      corsOrigins: e.CORS_ORIGINS,
      rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
      metricsToken: e.METRICS_TOKEN || undefined,
    },
    weather: { disabled: e.WEATHER_DISABLED, baseUrl: e.OPEN_METEO_BASE_URL },
    auth: authConfig(e, databasePath),
  };
}

function authConfig(e: z.infer<typeof EnvSchema>, databasePath: string): AuthConfig {
  const production = e.NODE_ENV === 'production';
  const https = e.CORS_ORIGINS.some((o) => o.startsWith('https://'));
  return {
    production,
    devMode: !production,
    secret: resolveSecret(e, databasePath),
    timezone: e.CAMPUS_TIMEZONE,
    accessTtlSeconds: e.ACCESS_TOKEN_TTL_SECONDS,
    refreshTtlDays: e.REFRESH_TOKEN_TTL_DAYS,
    cookieSecure: e.COOKIE_SECURE === 'auto' ? production || https : e.COOKIE_SECURE === '1',
    rateLimitPerMinute: e.AUTH_RATE_LIMIT_PER_MINUTE,
    demoMode: e.DEMO_MODE === undefined ? !production : e.DEMO_MODE === '1',
    emailDomains: e.ALLOWED_EMAIL_DOMAINS.map((d) => d.toLowerCase()),
    email: {
      provider: e.EMAIL_PROVIDER,
      from: e.EMAIL_FROM,
      smtp: {
        host: e.SMTP_HOST,
        port: e.SMTP_PORT,
        user: e.SMTP_USER,
        pass: e.SMTP_PASS,
        secure: e.SMTP_SECURE,
      },
    },
    sms: {
      provider: e.SMS_PROVIDER,
      sid: e.TWILIO_ACCOUNT_SID,
      token: e.TWILIO_AUTH_TOKEN,
      from: e.TWILIO_FROM,
    },
  };
}
