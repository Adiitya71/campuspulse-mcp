/**
 * In-process stack for the browser scripts (test:ui, screenshots): the MCP server over Streamable HTTP on
 * an isolated, freshly seeded database, a host with the mock LLM, and a second host whose MCP server is
 * down (for the error state). Ports are free ephemeral ones; nothing here touches the demo database.
 */
import type { AddressInfo } from 'node:net';
import { freePort, reseed, useSmokeEnv } from './demoEnv.js';

export async function startUiStack() {
  useSmokeEnv();
  await reseed();
  const { loadConfig } = await import('../../server/src/config.js');
  const { bootstrap } = await import('../../server/src/bootstrap.js');
  const { createHttpApp } = await import('../../server/src/http/app.js');
  const { startHost } = await import('../../host/src/server.js');
  const { loadHostConfig } = await import('../../host/src/config.js');
  const { loadSeededUsers } = await import('../../host/src/mcpClient.js');

  // The account API only answers browsers from allowed origins, so the host's ports are chosen first.
  process.env.AUTH_RATE_LIMIT_PER_MINUTE = '3000'; // two browsers log in back to back from one IP
  const [hp, sp] = [await freePort(), await freePort()];
  process.env.CORS_ORIGINS = [`http://127.0.0.1:${hp}`, `http://localhost:${hp}`].join(',');
  // Captures the one-time codes the account system would email or text, so the tests can read them.
  const sent: Array<{ to: string; text: string }> = [];
  const capture = {
    name: 'capture',
    send: (m: { to: string; text: string }) => {
      sent.push(m);
      return Promise.resolve();
    },
  };
  const outbox = {
    codeFor(to: string): string {
      const m = [...sent].reverse().find((x) => x.to === to);
      const code = m && /\b(\d{6})\b/.exec(m.text);
      if (!code) throw new Error(`no code sent to ${to}`);
      return code[1]!;
    },
  };
  const deps = bootstrap(loadConfig(), { email: capture, sms: capture });
  const mcp = createHttpApp(deps).listen(0, '127.0.0.1');
  await new Promise((r) => mcp.once('listening', r));
  const mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

  const hostEnv = async (extra: Record<string, string>, ports?: [number, number]) => {
    const [h, s] = ports ?? [await freePort(), await freePort()];
    return loadHostConfig({
      ...process.env,
      HOST_PORT: String(h),
      SANDBOX_PORT: String(s),
      DEMO_DEFAULT: '1', // browser tests start in demo mode; the real login has its own checks
      ...extra,
    });
  };
  const host = await startHost(await hostEnv({ MCP_TRANSPORT: 'http', MCP_URL: mcpUrl }, [hp, sp]), {
    quiet: true,
  });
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
    outbox,
    db: deps.repos.db,
    mcpBase: mcpUrl.replace(/\/mcp$/, ''),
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
