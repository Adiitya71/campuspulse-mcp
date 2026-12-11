/**
 * Import this FIRST. zod (inside the MCP SDK) probes `new Function` to choose its JIT when each schema is
 * built, i.e. while the SDK modules load. Our strict CSP forbids eval, which Chrome reports as a CSP issue
 * (and the probe can only fail). Switching the JIT off before those modules run avoids the probe entirely.
 */
import { config } from 'zod/v4/core';

config({ jitless: true });
