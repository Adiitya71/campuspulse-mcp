import { createProviders, type EmailProvider, type SmsProvider } from './accounts/providers.js';
import { AccountService } from './accounts/service.js';
import { loadConfig, type AppConfig } from './config.js';
import type { AppDeps } from './context.js';
import { openDatabase } from './db/connection.js';
import { Repos } from './db/repos.js';
import { LiveBus } from './services/bus.js';
import { Notifier } from './portal/notifier.js';
import { RoleRequests } from './portal/roleRequests.js';
import { SettingsStore } from './portal/settings.js';
import { WeatherService } from './services/weather.js';

/** Wires the long-lived dependencies (config, DB, weather client) for an entry point. */
export function bootstrap(
  config: AppConfig = loadConfig(),
  mail: { email: EmailProvider; sms: SmsProvider } = createProviders(config.auth),
): AppDeps {
  const repos = new Repos(openDatabase(config.databasePath));
  const weather = new WeatherService({
    baseUrl: config.weather.baseUrl,
    timezone: config.campus.timezone,
    disabled: config.weather.disabled,
  });
  const accounts = new AccountService(repos, config.auth, mail);
  const now = () => new Date();
  const bus = new LiveBus();
  const notifier = new Notifier(repos.db, accounts, now, bus, config.campus.timezone);
  const roleRequests = new RoleRequests(repos.db, notifier, now);
  const settings = new SettingsStore(repos.db, now);
  return { config, repos, weather, accounts, notifier, roleRequests, settings, bus, now };
}
