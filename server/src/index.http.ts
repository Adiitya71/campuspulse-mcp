/**
 * Streamable HTTP entry point (remote deployments). Stateless: each POST /mcp builds
 * a fresh McpServer for the authenticated caller. Health check: GET /healthz.
 * In production put it behind HTTPS (TLS-terminating proxy); API keys must never travel over plain HTTP.
 */
import { bootstrap } from './bootstrap.js';
import { createHttpApp } from './http/app.js';
import { logger } from './lib/logger.js';

const deps = bootstrap();
const { host, port } = deps.config.http;
const app = createHttpApp(deps);
const server = app.listen(port, host, () => {
  logger.info('campuspulse HTTP server listening', {
    url: `http://${host}:${port}/mcp`,
    health: `http://${host}:${port}/healthz`,
  });
});
const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
