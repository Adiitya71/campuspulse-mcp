import type { AppDeps } from '../context.js';
import { logger } from '../lib/logger.js';
import { purgeDeleted } from './privacy.js';
import { runWeatherAlerts } from './weatherAlerts.js';

/**
 * Background jobs, started by the HTTP server (not in tests, which call the functions directly):
 *  - outbox flush every 15 s (delivers email/SMS, retries failures with back-off),
 *  - weather alerts every 30 min (the job de-duplicates, so it is safe to run often),
 *  - purge of soft-deleted accounts and old idempotency keys, once an hour.
 * Timers are unref'd so they never keep the process alive, and each run is wrapped so one failure cannot
 * stop the schedule.
 */
export function startJobs(deps: AppDeps): () => void {
  const guard = (name: string, fn: () => Promise<unknown> | unknown) => async () => {
    try {
      await fn();
    } catch (e) {
      logger.error('job failed', { job: name, error: String(e) });
    }
  };
  const timers = [
    setInterval(
      guard('outbox', () => deps.notifier.outbox.flush()),
      15_000,
    ),
    setInterval(
      guard('weather-alerts', () => runWeatherAlerts(deps)),
      30 * 60_000,
    ),
    setInterval(
      guard('purge', () => {
        purgeDeleted(deps);
        deps.repos.db
          .prepare('DELETE FROM idempotency WHERE created_at < ?')
          .run(new Date(deps.now().getTime() - 24 * 3600_000).toISOString());
      }),
      3600_000,
    ),
  ];
  for (const t of timers) t.unref();
  return () => timers.forEach(clearInterval);
}
