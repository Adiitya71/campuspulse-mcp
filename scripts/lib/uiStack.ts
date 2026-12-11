/**
 * In-process stack for the browser scripts (test:ui, screenshots): the MCP server over Streamable HTTP on
 * an isolated, freshly seeded database, a host with the mock LLM, and a second host whose MCP server is
 * down (for the error state). Ports are free ephemeral ones; nothing here touches the demo database.
 */
import type { AddressInfo } from 'node:net';
import { freePort, reseed, useSmokeEnv } from './demoEnv.js';

export async function startUiStack() {
  useSmokeEnv();
  reseed();
  const { loadConfig } = await import('../../server/src/config.js');
  const { bootstrap } = await import('../../server/src/bootstrap.js');
  const { createHttpApp } = await import('../../server/src/http/app.js');
  const { startHost } = await import('../../host/src/server.js');
  const { loadHostConfig } = await import('../../host/src/config.js');
  const { loadSeededUsers } = await import('../../host/src/mcpClient.js');

  const deps = bootstrap(loadConfig());
  const mcp = createHttpApp(deps).listen(0, '127.0.0.1');
  await new Promise((r) => mcp.once('listening', r));
  const mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

  const hostEnv = async (extra: Record<string, string>) => {
    const [hp, sp] = [await freePort(), await freePort()];
    return loadHostConfig({ ...process.env, HOST_PORT: String(hp), SANDBOX_PORT: String(sp), ...extra });
  };
  const host = await startHost(await hostEnv({ MCP_TRANSPORT: 'http', MCP_URL: mcpUrl }), { quiet: true });
  const deadPort = await freePort();
  const brokenHost = await startHost(
    await hostEnv({
      MCP_TRANSPORT: 'http',
      MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
      MCP_CONNECT_TIMEOUT_MS: '3000',
    }),
    { quiet: true },
  );
  return {
    host,
    brokenHost,
    users: loadSeededUsers(process.env.CAMPUSPULSE_KEYS_FILE),
    async close(): Promise<void> {
      await host.close();
      await brokenHost.close();
      await new Promise((r) => mcp.close(r));
      deps.repos.db.close();
    },
  };
}
export type UiStack = Awaited<ReturnType<typeof startUiStack>>;
