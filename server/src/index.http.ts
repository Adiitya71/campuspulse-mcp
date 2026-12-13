/**
 * Streamable HTTP entry point (remote deployments). Stateless: each POST /mcp builds
 * a fresh McpServer for the authenticated caller. Health check: GET /healthz.
 * In production put it behind HTTPS (TLS-terminating proxy); API keys must never travel over plain HTTP.
 */
import { bootstrap } from './bootstrap.js';
import { describeEmail } from './accounts/providers.js';
import { createHttpApp } from './http/app.js';
import { startJobs } from './services/jobs.js';
import { logger } from './lib/logger.js';

const deps = bootstrap();
const { host, port } = deps.config.http;
const app = createHttpApp(deps);
if (process.env.LOG_SILENT !== '1') process.stderr.write(`[mcp] ${describeEmail(deps.config.auth)}\n`);
const server = app.listen(port, host, () => {
  logger.info('campuspulse HTTP server listening', {
    url: `http://${host}:${port}/mcp`,
    health: `http://${host}:${port}/healthz`,
  });
});
const stopJobs = startJobs(deps);
const shutdown = () => {
  stopJobs();
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
