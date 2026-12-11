import * as z from 'zod/v4';
import { logger } from '../lib/logger.js';
import { localDate } from '../lib/time.js';

/** Weather for one local day, or an explanation of why it is unavailable. */
export type WeatherInfo =
  | {
      available: true;
      date: string;
      rain_probability: number | null;
      temp_min_c: number | null;
      temp_max_c: number | null;
      summary: string;
      source: 'open-meteo';
    }
  | { available: false; reason: string };

/** Validates the subset of the Open-Meteo `v1/forecast` response we rely on. */
export const OpenMeteoDailySchema = z.object({
  daily: z.object({
    time: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    precipitation_probability_max: z.array(z.number().min(0).max(100).nullable()),
    temperature_2m_max: z.array(z.number().nullable()),
    temperature_2m_min: z.array(z.number().nullable()),
  }),
});

interface DayForecast {
  rain: number | null;
  tmin: number | null;
  tmax: number | null;
}

export interface WeatherServiceOptions {
  baseUrl: string;
  timezone: string;
  disabled?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** Failures are cached briefly so a dead API is not hammered on every tool call. */
  failureTtlMs?: number;
  retryDelayMs?: number;
}

type CacheEntry = { expires: number; value: Map<string, DayForecast> } | { expires: number; error: string };

/** How many days ahead Open-Meteo forecasts (its max is 16). */
export const FORECAST_DAYS = 16;

/**
 * Client for the Open-Meteo forecast API.
 * - 5 s timeout per attempt, one retry with backoff
 * - 10 minute in-memory cache per (rounded) coordinate, plus in-flight de-duplication
 * - response validated with zod
 * - never throws: failures become `{ available: false, reason }`
 */
export class WeatherService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<CacheEntry>>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: WeatherServiceOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** Weather for the local day containing `startsAt` at the given coordinates. */
  async forEvent(lat: number, lon: number, startsAt: string): Promise<WeatherInfo> {
    const day = localDate(startsAt, this.opts.timezone);
    const days = await this.forecast(lat, lon);
    if ('error' in days) return { available: false, reason: days.error };
    const f = days.get(day);
    if (!f)
      return {
        available: false,
        reason: `No forecast for ${day} (Open-Meteo covers the next ${FORECAST_DAYS} days).`,
      };
    return { available: true, date: day, ...describe(f), source: 'open-meteo' };
  }

  /** Rain probability per local day, for slot ranking. Empty map when unavailable. */
  async rainByDay(lat: number, lon: number): Promise<{ map: Map<string, number | null>; error?: string }> {
    const days = await this.forecast(lat, lon);
    if ('error' in days) return { map: new Map(), error: days.error };
    return { map: new Map([...days].map(([k, v]) => [k, v.rain])) };
  }

  private async forecast(lat: number, lon: number): Promise<Map<string, DayForecast> | { error: string }> {
    if (this.opts.disabled) return { error: 'Weather lookups are disabled on this server.' };
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > this.now()) return 'error' in hit ? { error: hit.error } : hit.value;

    let p = this.inflight.get(key);
    if (!p) {
      p = this.load(lat, lon).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    const entry = await p;
    this.cache.set(key, entry);
    return 'error' in entry ? { error: entry.error } : entry.value;
  }

  private async load(lat: number, lon: number): Promise<CacheEntry> {
    const url = new URL('/v1/forecast', this.opts.baseUrl);
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lon.toFixed(4));
    url.searchParams.set('daily', 'precipitation_probability_max,temperature_2m_max,temperature_2m_min');
    url.searchParams.set('timezone', this.opts.timezone);
    url.searchParams.set('forecast_days', String(FORECAST_DAYS));

    const attempts = 2;
    let lastError = 'unknown error';
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep((this.opts.retryDelayMs ?? 400) * 2 ** (i - 1));
      try {
        const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const parsed = OpenMeteoDailySchema.safeParse(await res.json());
        if (!parsed.success) throw new Error('unexpected response shape');
        const d = parsed.data.daily;
        const map = new Map<string, DayForecast>();
        d.time.forEach((day, idx) =>
          map.set(day, {
            rain: d.precipitation_probability_max[idx] ?? null,
            tmax: d.temperature_2m_max[idx] ?? null,
            tmin: d.temperature_2m_min[idx] ?? null,
          }),
        );
        return { expires: this.now() + (this.opts.cacheTtlMs ?? 10 * 60_000), value: map };
      } catch (err) {
        lastError =
          err instanceof Error ? (err.name === 'TimeoutError' ? 'timeout' : err.message) : String(err);
        logger.warn('open-meteo request failed', { attempt: i + 1, error: lastError });
      }
    }
    return {
      expires: this.now() + (this.opts.failureTtlMs ?? 60_000),
      error: `Weather service unavailable (${lastError}).`,
    };
  }
}

function describe(f: DayForecast): {
  rain_probability: number | null;
  temp_min_c: number | null;
  temp_max_c: number | null;
  summary: string;
} {
  const rain = f.rain;
  const label =
    rain === null
      ? 'Rain chance unknown'
      : rain >= 60
        ? 'Rain likely'
        : rain >= 30
          ? 'Chance of rain'
          : 'Mostly dry';
  const temps = f.tmin !== null && f.tmax !== null ? `, ${Math.round(f.tmin)}-${Math.round(f.tmax)} °C` : '';
  return {
    rain_probability: rain,
    temp_min_c: f.tmin,
    temp_max_c: f.tmax,
    summary: `${label}${rain !== null ? ` (${rain}%)` : ''}${temps}`,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
