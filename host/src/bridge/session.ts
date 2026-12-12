import { setToken } from './token.js';

/**
 * Browser side of the login: talks to the account API (/auth/*) on the MCP server's origin.
 * silentRefresh() asks for a CSRF token, then trades the httpOnly refresh cookie for a new 15-minute access
 * token (the cookie itself rotates on every call). It re-arms itself at 80% of the token's life, so the
 * user never sees an expiry. If a refresh ever fails, the user is sent to the login page.
 */
export interface AccountUser {
  id: number;
  name: string;
  email: string;
  role: 'student' | 'organizer' | 'admin';
}
/**
 * The account API origin as seen from THIS page. On loopback the page may be opened as localhost or
 * 127.0.0.1; the API must use the same name, or the SameSite=Strict cookie (different "site") is never sent.
 */
export function apiBase(authUrl: string): string {
  const u = new URL(authUrl);
  const loop = ['127.0.0.1', 'localhost'];
  if (loop.includes(u.hostname) && loop.includes(location.hostname)) u.hostname = location.hostname;
  return u.origin;
}
let timer: ReturnType<typeof setTimeout> | undefined;
let base = '';

async function call<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(base + path, { credentials: 'include', ...init });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

export async function silentRefresh(authUrl: string): Promise<AccountUser | null> {
  base = apiBase(authUrl);
  const c = await call<{ csrf?: string }>('/auth/csrf');
  if (!c.ok || !c.data.csrf) return null;
  const r = await call<{ access_token: string; expires_in: number; user: AccountUser }>('/auth/refresh', {
    method: 'POST',
    headers: { 'X-CSRF-Token': c.data.csrf },
  });
  if (!r.ok) return null;
  setToken(r.data.access_token);
  clearTimeout(timer);
  timer = setTimeout(
    () => void silentRefresh(base).then((u) => u || location.replace('/login')),
    r.data.expires_in * 800,
  );
  return r.data.user;
}

export async function logout(): Promise<void> {
  const c = await call<{ csrf?: string }>('/auth/csrf');
  if (c.data.csrf) await call('/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': c.data.csrf } });
  setToken(undefined);
  clearTimeout(timer);
  location.replace('/login');
}
