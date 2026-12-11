import { loadConfig, type AppConfig } from './config.js';
import type { AppDeps } from './context.js';
import { openDatabase } from './db/connection.js';
import { Repos } from './db/repos.js';
import { WeatherService } from './services/weather.js';

/** Wires the long-lived dependencies (config, DB, weather client) for an entry point. */
export function bootstrap(config: AppConfig = loadConfig()): AppDeps {
  const repos = new Repos(openDatabase(config.databasePath));
  const weather = new WeatherService({
    baseUrl: config.weather.baseUrl,
    timezone: config.campus.timezone,
    disabled: config.weather.disabled,
  });
  return { config, repos, weather, now: () => new Date() };
}
