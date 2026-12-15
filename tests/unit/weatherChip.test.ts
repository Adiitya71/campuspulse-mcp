import { describe, expect, it } from 'vitest';
import { conditionFor, weatherChip } from '../../server/src/lib/weatherChip.js';

const fc = (rain: number | null, temp: number | null) => ({
  available: true as const,
  rain_probability: rain,
  temp_max_c: temp,
});

describe('weatherChip', () => {
  it('outdoor with rain: rain icon, temperature and rain chance, accessible name', () => {
    const c = weatherChip({ outdoor: true, weather: fc(80, 22.4) });
    expect(c).toMatchObject({ kind: 'forecast', condition: 'rain', icon: 'cloud-rain' });
    expect(c.text).toBe('Rain · 22°C · 80%');
    expect(c.label).toContain('80 percent chance of rain');
  });

  it('outdoor and clear: sun icon, amber condition', () => {
    const c = weatherChip({ outdoor: true, weather: fc(10, 25) });
    expect(c).toMatchObject({ kind: 'forecast', condition: 'clear', icon: 'sun' });
    expect(c.text).toBe('Clear · 25°C · 10%');
  });

  it('cloudy between 30 and 59 percent; a freezing day with precipitation is snow', () => {
    expect(weatherChip({ outdoor: true, weather: fc(45, 18) })).toMatchObject({
      condition: 'cloud',
      icon: 'cloud',
    });
    expect(weatherChip({ outdoor: true, weather: fc(70, -3) })).toMatchObject({
      condition: 'snow',
      icon: 'snowflake',
    });
    expect(conditionFor(0, 20)).toBe('clear');
    expect(conditionFor(60, 20)).toBe('rain');
  });

  it('indoor: an Indoor chip with a roof icon, no rain chance, even if a forecast came along', () => {
    for (const weather of [undefined, fc(90, 20)]) {
      const c = weatherChip({ outdoor: false, weather });
      expect(c).toMatchObject({ kind: 'indoor', condition: null, icon: 'roof', text: 'Indoor' });
      expect(c.text).not.toMatch(/%/);
    }
  });

  it('unavailable forecast: a muted "Forecast not available", never a made-up value', () => {
    const cases = [
      undefined,
      null,
      { available: false, reason: 'Weather service unavailable (timeout).' },
      { available: true, rain_probability: null, temp_max_c: null },
    ];
    for (const weather of cases) {
      const c = weatherChip({ outdoor: true, weather });
      expect(c).toMatchObject({ kind: 'unavailable', condition: null, text: 'Forecast not available' });
      expect(c.text).not.toMatch(/\d/);
    }
    expect(weatherChip({ outdoor: true, weather: cases[2]! }).label).toContain('timeout');
  });

  it('a missing rain chance is not turned into "Clear" or 0%', () => {
    const c = weatherChip({ outdoor: true, weather: fc(null, 21) });
    expect(c.text).toBe('Forecast · 21°C');
    expect(c.condition).toBe('cloud');
  });
});
