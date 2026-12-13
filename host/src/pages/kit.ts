/**
 * Shared toolkit for the portal (/app) and the admin console (/admin): API client that adds the in-memory
 * bearer token and surfaces the server's request id on errors, sign-in bootstrap (silent refresh, then
 * /api/me), a tiny client-side router, toasts, dialogs, form helpers and formatting. All text goes through
 * textContent via the el() helper: nothing here ever sets innerHTML.
 */
import { button, el, hydrateIcons, icon } from '../bridge/dom.js';
import { apiBase, silentRefresh } from '../bridge/session.js';
import { getToken } from '../bridge/token.js';
import { toast } from '../bridge/toast.js';
import type { IconName } from '../bridge/icons.js';

export { button, el, hydrateIcons, icon, toast };
export type Child = Node | string | null | undefined | false;

export interface Me {
  user: { id: number; name: string; role: 'student' | 'organizer' | 'admin'; two_factor: boolean };
  timezone: string;
  unread: number;
  settings: { maintenance_banner: string; phone_verification: string };
  role_request: {
    id: number;
    status: string;
    reason: string;
    note: string | null;
    created_at: string;
  } | null;
}

/** API payloads are untyped JSON here; pages cast what they use. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'error',
    readonly requestId = '',
    readonly details?: Record<string, Json>,
  ) {
    super(message);
  }
}

let base = '';
export let tz = 'Asia/Kolkata';
export const apiOrigin = (): string => base;

/** JSON call to the API on the MCP server. Throws ApiError with the server's message and request id. */
export async function call<T = Json>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    const token = getToken();
    res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Is it running?', 'network');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, Json>;
  if (!res.ok)
    throw new ApiError(
      res.status,
      String(data.message ?? data.error ?? `HTTP ${res.status}`),
      String(data.error ?? 'error'),
      String(data.request_id ?? res.headers.get('X-Request-Id') ?? ''),
      data.details,
    );
  return data as T;
}
export const get = <T = Json>(p: string) => call<T>('GET', p);
export const post = <T = Json>(p: string, b: unknown = {}) => call<T>('POST', p, b);
export const put = <T = Json>(p: string, b: unknown) => call<T>('PUT', p, b);
export const patch = <T = Json>(p: string, b: unknown) => call<T>('PATCH', p, b);
export const del = <T = Json>(p: string) => call<T>('DELETE', p);

/** Query string from an object, skipping empty values. */
export const qs = (o: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Downloads a file from an authenticated endpoint (the bearer header cannot ride on a plain link). */
export async function download(path: string, filename: string): Promise<void> {
  const res = await fetch(base + path, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
  if (!res.ok) throw new ApiError(res.status, 'Download failed.');
  const url = URL.createObjectURL(await res.blob());
  const a = el('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Signs in from the refresh cookie and loads the profile; sends anonymous visitors to the login page. */
export async function startSession(): Promise<Me | null> {
  const cfg = (await (await fetch('/api/config')).json()) as { authUrl: string | null };
  if (!cfg.authUrl) throw new Error('Accounts are unavailable on this host (MCP_TRANSPORT=stdio).');
  base = apiBase(cfg.authUrl);
  const user = await silentRefresh(cfg.authUrl).catch(() => {
    throw new ApiError(0, 'Could not reach the account service. Is the MCP server running?', 'network');
  });
  if (!user) {
    location.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
    return null;
  }
  const me = await get<Me>('/api/me');
  tz = me.timezone;
  return me;
}

// ---------------------------------------------------------------- formatting
export const fmtDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );
export const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(
    new Date(iso),
  );
export const fmtWhen = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
export const fmtStamp = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
export const localDateInput = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
export function ago(iso: string): string {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmtDate(iso);
}
/** "2026-12-20" + "16:00" in campus time → ISO with the zone's offset (the server re-validates it). */
export function toIsoInTz(date: string, time: string): string {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(
    guess,
  );
  const off =
    (parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00').replace('GMT', '') || '+00:00';
  return `${date}T${time}:00${off.length === 3 ? off + ':00' : off}`;
}

// ---------------------------------------------------------------- small UI parts
export const pageStatus = (
  kind: 'loading' | 'empty' | 'error',
  title: string,
  hint = '',
  action?: Node,
): HTMLElement => {
  const box = el('div', `state state-${kind}`);
  if (kind === 'error') box.setAttribute('role', 'alert');
  box.append(
    icon(kind === 'error' ? 'circle-alert' : kind === 'loading' ? 'spinner' : 'calendar', 28),
    el('strong', '', title),
  );
  if (hint) box.append(el('p', '', hint));
  if (action) box.append(action);
  return box;
};
export const errorState = (e: unknown, retry?: () => void): HTMLElement => {
  const err = e instanceof ApiError ? e : new ApiError(0, e instanceof Error ? e.message : String(e));
  const b = retry ? button('btn sm', 'Try again', icon('retry', 14), 'Try again') : undefined;
  b?.addEventListener('click', retry!);
  const s = pageStatus('error', 'Something went wrong', err.message, b);
  if (err.requestId) s.append(el('small', 'req-id', `Request id: ${err.requestId}`));
  return s;
};
export const skeleton = (rows = 5): HTMLElement => {
  const s = el('div', 'skel');
  s.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < rows; i++) s.append(el('div', 'skel-row'));
  return s;
};
export const badge = (text: string, tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'accent' = 'neutral') =>
  el('span', `tag tag-${tone}`, text);
export const iconButton = (name: IconName, label: string, onClick: () => void, cls = 'pg-icon-btn') => {
  const b = button(cls, label, icon(name, 16));
  b.title = label;
  b.addEventListener('click', onClick);
  return b;
};
export function actionButton(
  label: string,
  onClick: () => void | Promise<void>,
  cls = 'btn sm',
  name?: IconName,
) {
  const b = button(cls, '', name ? icon(name, 14) : null, label);
  b.addEventListener('click', () => {
    b.disabled = true;
    Promise.resolve(onClick())
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), 'error'))
      .finally(() => (b.disabled = false));
  });
  return b;
}
/** Runs an API action with a toast on success or failure; returns true on success. */
export async function attempt(fn: () => Promise<unknown>, ok: string): Promise<boolean> {
  try {
    await fn();
    toast(ok, 'success');
    return true;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error', 6000);
    return false;
  }
}

/** Modal confirm (native <dialog>: focus trap and Esc come free). Optionally asks for a note. */
export function confirmDialog(o: {
  title: string;
  text: string;
  confirm: string;
  danger?: boolean;
  note?: { label: string; required?: boolean };
}): Promise<{ ok: boolean; note: string }> {
  return new Promise((resolve) => {
    const dlg = el('dialog', 'dialog');
    const form = el('form', 'dialog-body');
    form.method = 'dialog';
    const title = el('h2', '', o.title);
    title.id = 'dlg-title';
    dlg.setAttribute('aria-labelledby', 'dlg-title');
    const area = o.note ? el('textarea', 'input') : null;
    if (area) {
      area.rows = 3;
      area.maxLength = 300;
      area.id = 'dlg-note';
      if (o.note?.required) area.required = true;
    }
    const cancel = button('btn', '', 'Cancel');
    const ok = button(`btn ${o.danger ? 'danger' : 'primary'}`, '', o.confirm);
    ok.type = 'submit';
    form.append(title, el('p', '', o.text));
    if (area && o.note)
      form.append(Object.assign(el('label', 'field-label', o.note.label), { htmlFor: 'dlg-note' }), area);
    form.append(el('div', 'dialog-actions', cancel, ok));
    dlg.append(form);
    let result = false;
    cancel.addEventListener('click', () => dlg.close());
    form.addEventListener('submit', () => (result = true));
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve({ ok: result, note: area?.value.trim() ?? '' });
    });
    document.body.append(dlg);
    dlg.showModal();
    (area ?? ok).focus();
  });
}

// ---------------------------------------------------------------- data table (server-side paging and sorting)
export interface Col<T> {
  label: string;
  sort?: string;
  cell: (row: T) => Child;
  cls?: string;
}
export function dataTable<T>(o: {
  cols: Col<T>[];
  load: (q: {
    page: number;
    pageSize: number;
    sort: string;
    dir: 'asc' | 'desc';
  }) => Promise<{ rows: T[]; total: number; pages: number }>;
  empty: { title: string; hint?: string };
  caption: string;
  sort?: { key: string; dir: 'asc' | 'desc' };
  pageSize?: number;
}) {
  const root = el('div', 'table-wrap');
  const state = { page: 1, sort: o.sort?.key ?? '', dir: o.sort?.dir ?? ('desc' as 'asc' | 'desc') };
  async function reload(): Promise<void> {
    root.replaceChildren(skeleton());
    root.setAttribute('aria-busy', 'true');
    try {
      const r = await o.load({
        page: state.page,
        pageSize: o.pageSize ?? 15,
        sort: state.sort,
        dir: state.dir,
      });
      if (!r.rows.length && state.page > 1) {
        state.page = 1;
        return reload();
      }
      root.replaceChildren(r.rows.length ? render(r) : pageStatus('empty', o.empty.title, o.empty.hint));
    } catch (e) {
      root.replaceChildren(errorState(e, () => void reload()));
    } finally {
      root.removeAttribute('aria-busy');
    }
  }
  function render(r: { rows: T[]; total: number; pages: number }): HTMLElement {
    const table = el('table', 'table');
    table.append(el('caption', 'sr-only', o.caption));
    const head = el('tr');
    for (const c of o.cols) {
      const th = el('th', c.cls);
      th.scope = 'col';
      if (c.sort) {
        const active = state.sort === c.sort;
        th.setAttribute('aria-sort', active ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none');
        const b = button('th-sort', '', c.label, active ? (state.dir === 'asc' ? ' ▲' : ' ▼') : '');
        b.setAttribute('aria-label', `Sort by ${c.label}`);
        b.addEventListener('click', () => {
          state.dir = active && state.dir === 'asc' ? 'desc' : 'asc';
          state.sort = c.sort!;
          state.page = 1;
          void reload();
        });
        th.append(b);
      } else th.append(c.label);
      head.append(th);
    }
    table.append(el('thead', '', head));
    const body = el('tbody');
    for (const row of r.rows) {
      const tr = el('tr');
      for (const c of o.cols) tr.append(el('td', c.cls, c.cell(row)));
      body.append(tr);
    }
    table.append(body);
    const prev = button('btn sm', '', icon('chevron-left', 14), 'Previous');
    const next = button('btn sm', '', 'Next', icon('chevron-right', 14));
    prev.disabled = state.page <= 1;
    next.disabled = state.page >= r.pages;
    prev.addEventListener('click', () => ((state.page -= 1), void reload()));
    next.addEventListener('click', () => ((state.page += 1), void reload()));
    const pager = el(
      'nav',
      'pager',
      el('span', '', `${r.total} total · page ${state.page} of ${r.pages}`),
      el('span', 'spacer'),
      prev,
      next,
    );
    pager.setAttribute('aria-label', 'Pagination');
    return el('div', '', el('div', 'table-scroll', table), pager);
  }
  void reload();
  return { el: root, reload, goFirst: () => ((state.page = 1), reload()) };
}

// ---------------------------------------------------------------- forms
export function field(id: string, label: string, input: HTMLElement, hint?: string): HTMLElement {
  input.id = id;
  const f = el('div', 'form-field', Object.assign(el('label', 'field-label', label), { htmlFor: id }), input);
  if (hint) {
    const h = el('small', 'field-hint', hint);
    h.id = `${id}-hint`;
    input.setAttribute('aria-describedby', h.id);
    f.append(h);
  }
  return f;
}
export function input(type: string, value = '', attrs: Record<string, string> = {}): HTMLInputElement {
  const i = el('input', 'input');
  i.type = type;
  i.value = value;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  return i;
}
export function select(options: Array<[string, string]>, value = ''): HTMLSelectElement {
  const s = el('select', 'input');
  for (const [v, l] of options) {
    const o = el('option', '', l);
    o.value = v;
    s.append(o);
  }
  s.value = value;
  return s;
}
export const debounce = <A extends unknown[]>(fn: (...a: A) => void, ms = 250) => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...a: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};
