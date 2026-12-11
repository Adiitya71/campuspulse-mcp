import 'dotenv/config';
import * as z from 'zod/v4';

const Env = z.object({
  HOST_PORT: z.coerce.number().int().default(5173),
  SANDBOX_PORT: z.coerce.number().int().default(5174),
  MCP_TRANSPORT: z.enum(['stdio', 'http']).default('stdio'),
  MCP_URL: z.url().default('http://127.0.0.1:3001/mcp'),
  LLM_PROVIDER: z.enum(['gemini', 'mock']).default('mock'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  CAMPUS_TIMEZONE: z.string().default('Asia/Kolkata'),
  /** Seeded demo keys (written by `npm run seed`). */
  CAMPUSPULSE_KEYS_FILE: z.string().default('.keys.local.json'),
});

export type HostConfig = z.infer<typeof Env>;
export const loadHostConfig = (env: NodeJS.ProcessEnv = process.env): HostConfig => Env.parse(env);
