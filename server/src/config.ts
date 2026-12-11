import 'dotenv/config';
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
  WEATHER_DISABLED: z
    .string()
    .default('0')
    .transform((v) => v === '1' || v.toLowerCase() === 'true'),
  OPEN_METEO_BASE_URL: z.url().default('https://api.open-meteo.com'),
});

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
  };
  weather: { disabled: boolean; baseUrl: string };
};

/** Reads and validates configuration from environment variables (fails fast on bad values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const e = EnvSchema.parse(env);
  return {
    databasePath: e.DATABASE_PATH === ':memory:' ? ':memory:' : path.resolve(e.DATABASE_PATH),
    campus: { lat: e.CAMPUS_LAT, lon: e.CAMPUS_LON, timezone: e.CAMPUS_TIMEZONE },
    stdioApiKey: e.CAMPUSPULSE_API_KEY || undefined,
    http: {
      port: e.HTTP_PORT,
      host: e.HTTP_HOST,
      allowedHosts: e.ALLOWED_HOSTS,
      corsOrigins: e.CORS_ORIGINS,
      rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
    },
    weather: { disabled: e.WEATHER_DISABLED, baseUrl: e.OPEN_METEO_BASE_URL },
  };
}
