/**
 * stdio entry point: the host spawns this process and speaks JSON-RPC over stdin/stdout.
 * The caller is identified by CAMPUSPULSE_API_KEY (same keys and roles as HTTP).
 * Logs go to stderr only; stdout is the protocol channel.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { resolveApiKey } from './auth/principal.js';
import { bootstrap } from './bootstrap.js';
import { createServer } from './createServer.js';
import { logger } from './lib/logger.js';

const deps = bootstrap();
const principal = resolveApiKey(deps.repos, deps.config.stdioApiKey);
if (!principal) {
  logger.error(
    'CAMPUSPULSE_API_KEY is missing or invalid. Run `npm run seed` and copy a key from .keys.local.json.',
  );
  process.exit(1);
}
logger.info('campuspulse stdio server starting', { userId: principal.userId, role: principal.role });

const handle = serveStdio(() => createServer(deps, principal));
const shutdown = () => {
  void handle.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
