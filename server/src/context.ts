import type { AppConfig } from './config.js';
import type { Repos } from './db/repos.js';
import type { WeatherService } from './services/weather.js';

/** Long-lived dependencies shared by every server instance (one per request on HTTP). */
export interface AppDeps {
  config: AppConfig;
  repos: Repos;
  weather: WeatherService;
  /** Injectable clock so tests are deterministic. */
  now: () => Date;
}
