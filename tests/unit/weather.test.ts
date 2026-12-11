import { describe, expect, it } from 'vitest';
import { OpenMeteoDailySchema, WeatherService } from '../../server/src/services/weather.js';
import { addDays, zonedToUtc } from '../../server/src/lib/time.js';
import { fakeFetch, fakeForecastBody, NOW, TZ } from '../helpers.js';

const today = '2026-12-11';
const svc = (
  mode: Parameters<typeof fakeFetch>[0],
  extra: Partial<ConstructorParameters<typeof WeatherService>[0]> = {},
) => {
  const f = fakeFetch(mode);
  let t = NOW.getTime();
  const s = new WeatherService({
    baseUrl: 'https://x.test',
    timezone: TZ,
    fetchImpl: f,
    now: () => t,
    retryDelayMs: 1,
    timeoutMs: 30,
    ...extra,
  });
  return { s, f, advance: (ms: number) => (t += ms) };
};

describe('OpenMeteoDailySchema', () => {
  it('accepts a real-shaped response', () => {
    expect(OpenMeteoDailySchema.safeParse(fakeForecastBody()).success).toBe(true);
  });
  it('rejects malformed responses', () => {
    expect(OpenMeteoDailySchema.safeParse({ daily: { time: ['x'] } }).success).toBe(false);
    const b = fakeForecastBody();
    b.daily.precipitation_probability_max[0] = 150;
    expect(OpenMeteoDailySchema.safeParse(b).success).toBe(false);
  });
});

describe('WeatherService', () => {
  it('returns the forecast for the local day of an event', async () => {
    const { s } = svc('ok');
    const w = await s.forEvent(19, 73, zonedToUtc(addDays(today, 1), 23 * 60 + 30, TZ)); // 23:30 IST = 18:00 UTC same local day
    expect(w).toMatchObject({ available: true, date: addDays(today, 1), rain_probability: 90 });
    if (w.available) expect(w.summary).toMatch(/Rain likely \(90%\), 21-32 °C/);
  });

  it('caches for 10 minutes, then refetches', async () => {
    const { s, f, advance } = svc('ok');
    await s.forEvent(19, 73, NOW.toISOString());
    await s.forEvent(19.0001, 73.0001, NOW.toISOString()); // same rounded coordinate
    expect(f.calls).toBe(1);
    advance(9 * 60_000);
    await s.rainByDay(19, 73);
    expect(f.calls).toBe(1);
    advance(2 * 60_000);
    await s.rainByDay(19, 73);
    expect(f.calls).toBe(2);
  });

  it('de-duplicates concurrent requests', async () => {
    const { s, f } = svc('ok');
    await Promise.all([1, 2, 3].map(() => s.rainByDay(19, 73)));
    expect(f.calls).toBe(1);
  });

  it.each(['down', 'http500', 'garbage', 'slow'] as const)(
    'degrades gracefully when the API is %s (one retry)',
    async (mode) => {
      const { s, f } = svc(mode);
      const w = await s.forEvent(19, 73, NOW.toISOString());
      expect(w.available).toBe(false);
      if (!w.available) expect(w.reason).toMatch(/Weather service unavailable/);
      expect(f.calls).toBe(2);
    },
  );

  it('caches failures briefly so a dead API is not hammered', async () => {
    const { s, f, advance } = svc('down');
    await s.forEvent(19, 73, NOW.toISOString());
    await s.forEvent(19, 73, NOW.toISOString());
    expect(f.calls).toBe(2);
    advance(61_000);
    await s.forEvent(19, 73, NOW.toISOString());
    expect(f.calls).toBe(4);
  });

  it('reports days beyond the 16-day horizon as unavailable', async () => {
    const { s } = svc('ok');
    const w = await s.forEvent(19, 73, zonedToUtc(addDays(today, 25), 600, TZ));
    expect(w).toMatchObject({ available: false });
    if (!w.available) expect(w.reason).toMatch(/16 days/);
  });

  it('can be disabled without network calls', async () => {
    const { s, f } = svc('ok', { disabled: true });
    expect((await s.forEvent(19, 73, NOW.toISOString())).available).toBe(false);
    expect(f.calls).toBe(0);
  });

  it('builds the documented Open-Meteo URL', async () => {
    let seen = '';
    const s = new WeatherService({
      baseUrl: 'https://api.open-meteo.com',
      timezone: TZ,
      fetchImpl: (async (u: URL) => {
        seen = String(u);
        return Response.json(fakeForecastBody());
      }) as unknown as typeof fetch,
    });
    await s.rainByDay(19.033, 73.0297);
    expect(seen).toContain('https://api.open-meteo.com/v1/forecast?');
    expect(seen).toContain('daily=precipitation_probability_max%2Ctemperature_2m_max%2Ctemperature_2m_min');
    expect(seen).toContain('timezone=Asia%2FKolkata');
  });
});
