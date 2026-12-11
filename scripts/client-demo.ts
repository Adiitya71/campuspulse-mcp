/**
 * Minimal MCP client over stdio: spawns the server, lists tools, calls search_events and
 * get_event_details. Usage: npx tsx scripts/client-demo.ts [student|organizer|admin]
 */
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { keyForRole, type LocalKey } from './keys.js';

const role = (process.argv[2] ?? 'student') as LocalKey['role'];
const key = keyForRole(role);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['--import', 'tsx', 'server/src/index.stdio.ts'],
  env: { ...(process.env as Record<string, string>), CAMPUSPULSE_API_KEY: key.api_key, LOG_SILENT: '1' },
});
const client = new Client({ name: 'campuspulse-demo-client', version: '1.0.0' });
await client.connect(transport);
console.log(`Connected as ${key.name} (${role}) to`, client.getServerVersion());

const { tools } = await client.listTools();
console.log('tools/list ->', tools.map((t) => t.name).join(', '));

const search = await client.callTool({ name: 'search_events', arguments: { page_size: 3 } });
console.log('\nsearch_events ->\n' + (search.content as Array<{ text: string }>)[0]!.text);

const first = (search.structuredContent as { events: Array<{ id: number }> }).events[0]!;
const details = await client.callTool({ name: 'get_event_details', arguments: { event_id: first.id } });
console.log('\nget_event_details ->\n' + (details.content as Array<{ text: string }>)[0]!.text);

await client.close();
