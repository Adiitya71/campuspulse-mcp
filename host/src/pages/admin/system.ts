/**
 * Admin Audit log, System health and Settings pages. Audit: filters (user, action, outcome, date range),
 * server-side paging, CSV export; phone numbers and emails arrive already masked from the server. Health:
 * one card per dependency with status, latency and the time of the last check. Settings: phone verification
 * mode, whether sign-ups are open, and a maintenance banner shown to every signed-in user.
 */
import {
  actionButton,
  attempt,
  badge,
  button,
  dataTable,
  debounce,
  download,
  el,
  errorState,
  field,
  fmtStamp,
  get,
  hydrateIcons,
  icon,
  input,
  put,
  qs,
  select,
  skeleton,
  toast,
} from '../kit.js';

interface AuditRow {
  id: number;
  ts: string;
  user_name: string | null;
  user_id: number | null;
  action: string;
  outcome: string;
  details: string;
  request_id: string;
}
export function auditPage(): Node {
  const user = input('search', '', { placeholder: 'User name, email or id', 'aria-label': 'Filter by user' });
  const action = input('search', '', {
    placeholder: 'Action or tool',
    'aria-label': 'Filter by action or tool',
  });
  const outcome = select([
    ['', 'Any outcome'],
    ['ok', 'ok'],
    ['denied', 'denied'],
    ['error', 'error'],
    ['fail', 'fail'],
  ]);
  outcome.setAttribute('aria-label', 'Filter by outcome');
  const from = input('date', '', { 'aria-label': 'From date' });
  const to = input('date', '', { 'aria-label': 'To date' });
  const params = () => ({
    user: user.value.trim(),
    action: action.value.trim(),
    outcome: outcome.value,
    from: from.value,
    to: to.value,
  });
  const t = dataTable<AuditRow>({
    caption: 'Audit log',
    cols: [
      { label: 'Time', sort: 'id', cell: (r) => el('time', '', fmtStamp(r.ts)) },
      { label: 'User', cell: (r) => r.user_name ?? (r.user_id ? `#${r.user_id}` : 'system') },
      { label: 'Action', cell: (r) => el('code', '', r.action) },
      {
        label: 'Outcome',
        cell: (r) =>
          badge(
            r.outcome,
            r.outcome === 'ok'
              ? 'ok'
              : r.outcome === 'denied' || r.outcome.startsWith('error')
                ? 'bad'
                : 'warn',
          ),
      },
      { label: 'Details', cell: (r) => el('code', 'details', r.details) },
      { label: 'Request', cell: (r) => el('small', 'muted', r.request_id.slice(0, 8)) },
    ],
    sort: { key: 'id', dir: 'desc' },
    pageSize: 20,
    load: ({ page, pageSize, dir }) =>
      get(`/api/admin/audit${qs({ ...params(), page, page_size: pageSize, dir })}`),
    empty: { title: 'No audit entries match', hint: 'Widen the date range or clear the filters.' },
  });
  const refilter = debounce(() => void t.goFirst());
  for (const f of [user, action]) f.addEventListener('input', refilter);
  for (const f of [outcome, from, to]) f.addEventListener('change', () => void t.goFirst());
  const exp = actionButton(
    'Export CSV',
    () => download(`/api/admin/audit.csv${qs(params())}`, 'audit-log.csv'),
    'btn sm',
    'download',
  );
  return el(
    'div',
    'stack',
    el('div', 'toolbar wrap', user, action, outcome, from, to, el('span', 'spacer'), exp),
    t.el,
  );
}

interface Check {
  name: string;
  status: string;
  latency_ms: number;
  detail: string;
  checked_at: string;
}
export function healthPage(): Node {
  const host = el('div', 'stack');
  async function load(): Promise<void> {
    host.replaceChildren(skeleton(3));
    try {
      const h = await get<{ version: string; uptime_seconds: number; node: string; checks: Check[] }>(
        '/api/admin/health',
      );
      const again = button('btn sm', '', icon('refresh', 14), 'Check again');
      again.addEventListener('click', () => void load());
      host.replaceChildren(
        el(
          'div',
          'toolbar',
          el(
            'span',
            '',
            `Version ${h.version} · Node ${h.node} · up ${Math.round(h.uptime_seconds / 60)} min`,
          ),
          el('span', 'spacer'),
          again,
        ),
        el(
          'div',
          'health',
          ...h.checks.map((c) =>
            el(
              'article',
              'card health-card',
              el('h2', 'section-title', c.name),
              badge(
                c.status === 'ok'
                  ? 'Healthy'
                  : c.status === 'disabled'
                    ? 'Disabled'
                    : c.status === 'degraded'
                      ? 'Degraded'
                      : 'Down',
                c.status === 'ok' ? 'ok' : c.status === 'down' ? 'bad' : 'warn',
              ),
              el('p', '', c.detail),
              el('small', 'muted', `${c.latency_ms} ms · checked ${fmtStamp(c.checked_at)}`),
            ),
          ),
        ),
      );
      hydrateIcons(host);
    } catch (e) {
      host.replaceChildren(errorState(e, () => void load()));
    }
  }
  void load();
  return host;
}

export async function settingsPage(): Promise<Node> {
  const s = await get<{ phone_verification: string; registration_open: boolean; maintenance_banner: string }>(
    '/api/admin/settings',
  );
  const phone = select(
    [
      ['off', 'Off'],
      ['optional', 'Optional (users may verify)'],
      ['required', 'Required'],
    ],
    s.phone_verification,
  );
  const open = el('input');
  open.type = 'checkbox';
  open.checked = s.registration_open;
  open.id = 'set-open';
  const banner = input('text', s.maintenance_banner, {
    maxlength: '200',
    placeholder: 'Shown at the top of every page. Leave empty for none.',
  });
  const save = button('btn primary', '', 'Save settings');
  const form = el(
    'form',
    'form card',
    field('set-phone', 'Phone verification', phone, 'Whether users are asked to verify their mobile number.'),
    el(
      'div',
      'form-field',
      el('label', 'check', open, ' New sign-ups are open'),
      el('small', 'field-hint', 'Turn off to stop new accounts (existing users are not affected).'),
    ),
    field('set-banner', 'Maintenance banner', banner),
    el('div', 'form-actions', save),
  );
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void attempt(
      () =>
        put('/api/admin/settings', {
          phone_verification: phone.value,
          registration_open: open.checked,
          maintenance_banner: banner.value.trim(),
        }),
      'Settings saved.',
    );
  });
  void toast;
  return form;
}
