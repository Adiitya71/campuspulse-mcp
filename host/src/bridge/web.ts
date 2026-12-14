/**
 * Browser side of the CampusPulse host (bundled to host/public/app.js + styles.css).
 * Layout: left rail (navigation) · center conversation · right dock (protocol inspector), with a
 * glass top bar (user switcher, connection pill, LLM badge, theme, Cmd+K). On phones the rail
 * becomes bottom tabs and the dock a bottom sheet.
 * Modules: chat (messages, tool steps, views), composer (input, chips, slash commands),
 * views (sandboxed ui:// cards), inspector (dock), palette (Cmd+K), theme, toast.
 * All dynamic text is set with textContent (no innerHTML).
 */
import './zodJitless.js'; // must stay first
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/design.css';
import { onBusy, renderWelcome, send } from './chat.js';
import { initComposer, setBusy, setHint } from './composer.js';
import { $, el, hydrateIcons, initials, MOD, transition, typing } from './dom.js';
import { initInspector, isDockOpen, onDockChange, setDock, toggleDock } from './inspector.js';
import { closePalette, initPalette, openPalette } from './palette.js';
import { logout, silentRefresh } from './session.js';
import { api, state, type Config, type Role, type ToolInfo, type User } from './state.js';
import {
  effectiveTheme,
  hostStyles,
  initTheme,
  onThemeChange,
  setThemePref,
  themePref,
  type ThemePref,
} from './theme.js';
import { toast } from './toast.js';
import { exitFullscreen } from './views.js';

// Tell the inline boot check (index.html) that the app script is running.
(window as unknown as { __cpBooted?: boolean }).__cpBooted = true;
document.querySelector('.boot-banner')?.remove();

// ---------------- connection status + error banner ----------------
function setStatus(kind: 'connecting' | 'ok' | 'error', text: string, title = ''): void {
  const pill = $('meta');
  pill.dataset.state = kind;
  pill.querySelector('.status-text')!.textContent = text;
  pill.title = title;
}
let retryAction: (() => void) | null = null;
function showConnError(title: string, reason: string, retry: () => void): void {
  setStatus('error', 'Disconnected', reason);
  $('conn-error-title').textContent = title;
  $('conn-error-reason').textContent = reason;
  // role=alert only while shown, so nothing is announced or exposed while connected.
  $('conn-error').setAttribute('role', 'alert');
  $('conn-error').hidden = false;
  retryAction = retry;
}
function hideConnError(): void {
  $('conn-error').hidden = true;
  $('conn-error').removeAttribute('role');
  $('conn-error-title').textContent = '';
  $('conn-error-reason').textContent = '';
  retryAction = null;
}
$('conn-retry').addEventListener('click', () => {
  const r = retryAction;
  hideConnError();
  r?.();
});

// ---------------- rail ----------------
function setRail(expanded: boolean): void {
  transition(() => document.body.classList.toggle('rail-open', expanded));
  $('rail-toggle').setAttribute('aria-expanded', String(expanded));
  $('rail-toggle').setAttribute('aria-label', expanded ? 'Collapse navigation' : 'Expand navigation');
}
const toggleRail = () => setRail(!document.body.classList.contains('rail-open'));
$('rail-toggle').addEventListener('click', toggleRail);
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('rail-open') && !(e.target as Element).closest('#rail'))
    setRail(false);
});
function setNav(which: string): void {
  document.querySelectorAll('.rail-item[data-nav]').forEach((b) => {
    if (b.getAttribute('data-nav') === which) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}
const NAV: Record<string, () => void> = {
  chat: () => {
    setNav('chat');
    $('input').focus();
  },
  events: () => {
    setNav('events');
    void send('Show events this week');
  },
  mine: () => {
    setNav('mine');
    void send('Show my registered events');
  },
  analytics: () => {
    setNav('analytics');
    void send('Show registration analytics');
  },
  inspector: () => toggleDock(),
  settings: () => openSettings(),
};
document.querySelectorAll<HTMLButtonElement>('.rail-item[data-nav]').forEach((b) =>
  b.addEventListener('click', () => {
    setRail(false);
    NAV[b.dataset.nav!]?.();
  }),
);
onDockChange((open) => $('rail-inspector').setAttribute('aria-pressed', String(open)));

// ---------------- settings dialog ----------------
const settings = $<HTMLDialogElement>('settings');
function openSettings(): void {
  closePalette();
  const pref = themePref();
  settings
    .querySelectorAll<HTMLInputElement>('input[name="theme"]')
    .forEach((r) => (r.checked = r.value === pref));
  const cfg = state.cfg;
  const info: Array<[string, string]> = [
    ['User', state.user ? `${state.user.name} (${state.user.role} #${state.user.id})` : 'not connected'],
    ['MCP server', cfg?.mcpTarget ?? '?'],
    ['Transport', cfg?.transport ?? '?'],
    ['LLM', cfg?.llm ?? '?'],
    ['Tools', state.tools.map((t) => t.name).join(', ') || 'none'],
    ['Build', cfg?.build ?? '?'],
  ];
  const dl = $('settings-info');
  dl.textContent = '';
  for (const [k, v] of info) dl.append(el('dt', '', k), el('dd', '', v));
  settings.showModal();
}
settings
  .querySelectorAll<HTMLInputElement>('input[name="theme"]')
  .forEach((r) => r.addEventListener('change', () => setThemePref(r.value as ThemePref)));
$('settings-close').addEventListener('click', () => settings.close());
$('settings-reset').addEventListener('click', () => {
  ['cp-dock-w', 'cp-inspector', 'cp-tab'].forEach((k) => localStorage.removeItem(k));
  setThemePref('system');
  document.body.style.removeProperty('--dock-w');
  setDock(window.innerWidth >= 1200);
  settings.close();
  toast('Layout and theme reset', 'success');
});
settings.addEventListener('click', (e) => {
  if (e.target === settings) settings.close();
});

// ---------------- theme ----------------
function themeIcon(): void {
  const dark = effectiveTheme() === 'dark';
  $('theme').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  $('theme').title = `${dark ? 'Light' : 'Dark'} theme (T)`;
}
onThemeChange((theme) => {
  themeIcon();
  const styles = { variables: hostStyles() };
  state.bridges.forEach((b) => void b.setHostContext({ theme, styles }));
});
$('theme').addEventListener('click', () => setThemePref(effectiveTheme() === 'dark' ? 'light' : 'dark'));

// ---------------- session / user switcher ----------------
const select = $<HTMLSelectElement>('role');
function fillUsers(users: Config['users']): void {
  select.textContent = '';
  const groups: Array<[Role, string]> = [
    ['admin', 'Admin'],
    ['organizer', 'Organizers'],
    ['student', 'Students'],
  ];
  for (const [role, label] of groups) {
    const g = el('optgroup');
    g.label = label;
    for (const u of users.filter((x) => x.role === role)) {
      const o = el('option', '', u.name);
      o.value = String(u.id);
      o.dataset.role = u.role;
      g.append(o);
    }
    if (g.childElementCount) select.append(g);
  }
  select.disabled = false;
}

interface SessionInfo {
  sessionId: string;
  role: Role;
  user: { name: string; id: number };
  tools: number;
  toolList?: ToolInfo[];
}
/** The logged-in account (null in demo mode, where the role switcher picks a seeded user). */
let account: User | null = null;
async function startSession(userId: number): Promise<void> {
  const user = account ?? state.cfg!.users.find((u) => u.id === userId) ?? state.cfg!.users[0]!;
  select.value = String(user.id);
  select.disabled = true;
  state.label = `${user.role} #${user.id}`;
  const av = $('avatar');
  av.textContent = initials(user.name);
  av.dataset.role = user.role;
  $('who').textContent = user.role;
  $('who').dataset.role = user.role;
  setStatus('connecting', 'Connecting…', `Connecting as ${user.name}`);
  hideConnError();
  let s: SessionInfo;
  try {
    s = await api('/api/session', account ? {} : { userId: user.id }, 25_000);
  } catch (err) {
    state.sessionId = '';
    showConnError(
      `Could not connect as ${user.name}`,
      (err as Error).message,
      () => void startSession(user.id),
    );
    return;
  } finally {
    select.disabled = false;
  }
  const switched = state.started && state.user?.id !== user.id;
  state.sessionId = s.sessionId;
  state.role = s.role;
  state.user = user;
  state.tools = s.toolList ?? [];
  if (!account) localStorage.setItem('cp-user', String(user.id));
  select.value = String(user.id);
  state.bridges.forEach((b) => void b.teardownResource({}).catch(() => undefined));
  state.bridges.clear();
  exitFullscreen();
  state.started = true;
  document.body.dataset.role = s.role;
  renderWelcome(user, switched);
  setHint(s.role);
  setNav('chat');
  const cfg = state.cfg!;
  setStatus('ok', `${s.tools} tools · MCP ${cfg.transport}`, `Connected to ${cfg.mcpTarget} as ${user.name}`);
  if (switched) toast(`Now acting as ${user.name} (${s.role}) · ${s.tools} tools`, 'success');
}
select.addEventListener('change', () => {
  const v = Number(select.value);
  if (v) void startSession(v);
});
function newChat(): void {
  if (state.user) void startSession(state.user.id);
}

// ---------------- keyboard shortcuts ----------------
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();
    return;
  }
  if (e.key === 'Escape') {
    if (exitFullscreen()) return void e.preventDefault();
    if (document.body.classList.contains('rail-open')) return setRail(false);
    if (window.innerWidth < 768 && isDockOpen()) return setDock(false);
  }
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  const run: Record<string, () => void> = {
    '/': () => $('input').focus(),
    i: toggleDock,
    t: () => setThemePref(effectiveTheme() === 'dark' ? 'light' : 'dark'),
    '[': toggleRail,
    '?': openSettings,
    n: newChat,
  };
  const fn = run[e.key];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

// ---------------- boot ----------------
async function main(): Promise<void> {
  setStatus('connecting', 'Loading…');
  try {
    state.cfg = await api<Config>('/api/config', undefined, 10_000);
    if (!state.cfg.users.length)
      throw new Error('No seeded users. Run `npm run seed`, then restart the host');
  } catch (err) {
    select.textContent = '';
    select.append(el('option', '', 'Unavailable'));
    showConnError('Could not load CampusPulse', (err as Error).message, () => void main());
    return;
  }
  $('llm').textContent = `LLM ${state.cfg.llm}`;
  $('llm').title =
    state.cfg.llm === 'mock'
      ? 'Deterministic mock model (no API key needed)'
      : `Model provider: ${state.cfg.llm}`;
  const flag = localStorage.getItem('cp-demo');
  const demoChosen = state.cfg.demoMode && (flag === '1' || (state.cfg.demoDefault && flag !== '0'));
  if (state.cfg.authUrl && !demoChosen) {
    // Real login: the refresh cookie gives us an access token, or we go to the login page.
    let me: Awaited<ReturnType<typeof silentRefresh>>;
    try {
      me = await silentRefresh(state.cfg.authUrl);
    } catch {
      showConnError(
        'Could not reach the account service',
        `Nothing answered at ${state.cfg.authUrl}. Is the MCP server running (npm run dev:all)?`,
        () => void main(),
      );
      return;
    }
    if (!me) return void location.replace('/login');
    account = { id: me.id, name: me.name, role: me.role };
    document.body.dataset.auth = 'account';
    $('account-name').textContent = me.name;
    select.hidden = true;
    $('logout').addEventListener('click', () => void logout());
    await startSession(me.id);
  } else if (state.cfg.demoMode) {
    // Demo mode: the old role switcher with seeded users, clearly marked.
    document.body.dataset.auth = 'demo';
    $('exit-demo').addEventListener('click', () => localStorage.setItem('cp-demo', '0'));
    fillUsers(state.cfg.users);
    const saved = Number(localStorage.getItem('cp-user'));
    const first = state.cfg.users.find((u) => u.role === 'student') ?? state.cfg.users[0]!;
    await startSession(state.cfg.users.some((u) => u.id === saved) ? saved : first.id);
  } else {
    showConnError(
      'Login is not available',
      'This host has no account API. Use MCP_TRANSPORT=http.',
      () => void main(),
    );
    return;
  }
  if (window.innerWidth >= 768) $('input').focus();
}

hydrateIcons();
initTheme();
themeIcon();
$('open-palette').addEventListener('click', openPalette);
$('palette-kbd').textContent = `${MOD} K`;
initComposer();
onBusy((busy) => {
  setBusy(busy);
  select.disabled = busy;
});
initPalette({ switchUser: (id) => void startSession(id), openSettings, toggleRail, newChat });
void initInspector().then(main);
