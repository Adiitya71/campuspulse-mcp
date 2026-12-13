import type { AppConfig } from './config.js';
import type { AccountService } from './accounts/service.js';
import type { Repos } from './db/repos.js';
import type { Notifier } from './portal/notifier.js';
import type { RoleRequests } from './portal/roleRequests.js';
import type { SettingsStore } from './portal/settings.js';
import type { LiveBus } from './services/bus.js';
import type { WeatherService } from './services/weather.js';

/** Long-lived dependencies shared by every server instance (one per request on HTTP). */
export interface AppDeps {
  config: AppConfig;
  repos: Repos;
  weather: WeatherService;
  accounts: AccountService;
  notifier: Notifier;
  roleRequests: RoleRequests;
  settings: SettingsStore;
  /** Live updates (SSE): seat counts, waitlist positions, notifications. */
  bus: LiveBus;
  /** Injectable clock so tests are deterministic. */
  now: () => Date;
}
