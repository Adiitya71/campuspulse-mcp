/**
 * What an event card's weather chip says. Pure and dependency-free, so the Events board (a sandboxed view),
 * the portal cards and the unit tests all use the same rules.
 *
 * - indoor venue            -> "Indoor" (the weather does not affect it)
 * - forecast not available  -> "Forecast not available" (never a made-up number)
 * - otherwise               -> "<Rain|Cloudy|Clear|Snow> · 22°C · 80%" from the cached daily forecast
 * Condition comes from the rain chance (>= 60 rain, >= 30 cloudy, else clear); a freezing day with
 * precipitation likely is snow. The temperature is the day's high.
 */
export interface ChipWeather {
  available: boolean;
  rain_probability?: number | null;
  temp_max_c?: number | null;
  reason?: string;
}
export type ChipKind = 'indoor' | 'unavailable' | 'forecast';
export type Condition = 'clear' | 'cloud' | 'rain' | 'snow';
export type ChipIcon = 'sun' | 'cloud' | 'cloud-rain' | 'snowflake' | 'roof';
export interface WeatherChip {
  kind: ChipKind;
  /** Drives the chip color and the card's top edge; null for indoor and unavailable (neutral). */
  condition: Condition | null;
  icon: ChipIcon;
  /** Visible text, e.g. "Rain · 22°C · 80%". */
  text: string;
  /** Tooltip and accessible name, e.g. "Rain, high of 22 degrees Celsius, 80 percent chance of rain". */
  label: string;
}

export function conditionFor(rain: number | null | undefined, tempMax: number | null | undefined): Condition {
  const r = rain ?? 0;
  if (r >= 30 && tempMax !== null && tempMax !== undefined && tempMax <= 0) return 'snow';
  return r >= 60 ? 'rain' : r >= 30 ? 'cloud' : 'clear';
}

const NAME: Record<Condition, string> = { clear: 'Clear', cloud: 'Cloudy', rain: 'Rain', snow: 'Snow' };
const ICON: Record<Condition, ChipIcon> = {
  clear: 'sun',
  cloud: 'cloud',
  rain: 'cloud-rain',
  snow: 'snowflake',
};

export function weatherChip(e: { outdoor: boolean; weather?: ChipWeather | null }): WeatherChip {
  if (!e.outdoor)
    return {
      kind: 'indoor',
      condition: null,
      icon: 'roof',
      text: 'Indoor',
      label: 'Indoor venue: the weather does not affect this event',
    };
  const w = e.weather;
  const rain = typeof w?.rain_probability === 'number' ? Math.round(w.rain_probability) : null;
  const temp = typeof w?.temp_max_c === 'number' ? Math.round(w.temp_max_c) : null;
  if (!w || !w.available || (rain === null && temp === null))
    return {
      kind: 'unavailable',
      condition: null,
      icon: 'cloud',
      text: 'Forecast not available',
      label: 'Forecast not available' + (w?.reason ? `: ${w.reason}` : ''),
    };
  // Without a rain chance we cannot call the sky, so stay neutral instead of guessing "Clear".
  const condition = rain === null ? 'cloud' : conditionFor(rain, temp);
  const parts = [rain === null ? 'Forecast' : NAME[condition]];
  if (temp !== null) parts.push(`${temp}°C`);
  if (rain !== null) parts.push(`${rain}%`);
  const spoken = [
    rain === null ? 'Forecast' : NAME[condition],
    temp !== null ? `high of ${temp} degrees Celsius` : null,
    rain !== null ? `${rain} percent chance of rain` : null,
  ].filter(Boolean);
  return {
    kind: 'forecast',
    condition,
    icon: ICON[condition],
    text: parts.join(' · '),
    label: spoken.join(', '),
  };
}
