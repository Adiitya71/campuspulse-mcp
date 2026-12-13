/**
 * Admin dashboard: live KPI tiles (refreshed every 15 seconds while the page is open), registrations over
 * the last 14 days (line chart), top categories (bar chart) and the most recent audit entries.
 */
import { barChart, lineChart } from '../charts.js';
import { badge, el, errorState, fmtStamp, get, hydrateIcons, pageStatus, skeleton } from '../kit.js';

interface Dash {
  kpis: { users: number; events: number; registrations: number; fill_rate: number; pending_requests: number };
  registrations_14d: Array<{ date: string; count: number }>;
  top_categories: Array<{ category: string; count: number }>;
  recent_audit: Array<{ id: number; ts: string; user_name: string | null; action: string; outcome: string }>;
}

interface Ops {
  requests: number;
  errors5xx: number;
  p95_ms: number | null;
  tool_calls: number;
  outbox: { pending: number; sent: number; dead: number };
  live_connections: number;
}

export function dashboardPage(): Node {
  const host = el('div', 'stack');
  let timer: ReturnType<typeof setInterval> | undefined;
  const tile = (label: string, value: string, href?: string) => {
    const t = el(href ? 'a' : 'div', 'kpi', el('span', 'kpi-value', value), el('span', 'kpi-label', label));
    if (href && t instanceof HTMLAnchorElement) {
      t.href = href;
      t.dataset.link = '';
    }
    return t;
  };
  async function load(first: boolean): Promise<void> {
    if (!host.isConnected && !first) return void clearInterval(timer);
    if (first) host.replaceChildren(skeleton(4));
    try {
      const [d, ops] = await Promise.all([get<Dash>('/api/admin/dashboard'), get<Ops>('/api/admin/metrics')]);
      const k = d.kpis;
      const recent = el('ul', 'audit-mini');
      for (const a of d.recent_audit)
        recent.append(
          el(
            'li',
            '',
            el('time', '', fmtStamp(a.ts)),
            el('span', '', a.user_name ?? 'system'),
            el('code', '', a.action),
            badge(a.outcome, a.outcome === 'ok' ? 'ok' : a.outcome === 'denied' ? 'bad' : 'neutral'),
          ),
        );
      host.replaceChildren(
        el(
          'div',
          'kpis',
          tile('Users', String(k.users), '/admin/users'),
          tile('Upcoming events', String(k.events), '/admin/events'),
          tile('Registrations', String(k.registrations), '/admin/registrations'),
          tile('Fill rate', `${k.fill_rate}%`),
          tile('Pending requests', String(k.pending_requests), '/admin/requests'),
        ),
        el(
          'section',
          'card',
          el('h2', 'section-title', 'Operations (since the server started)'),
          el(
            'div',
            'kpis',
            tile('Requests', String(ops.requests)),
            tile('Server errors (5xx)', String(ops.errors5xx)),
            tile('Slowest 5%', ops.p95_ms == null ? '–' : `≤ ${ops.p95_ms} ms`),
            tile('Tool calls', String(ops.tool_calls)),
            tile('Outbox waiting', String(ops.outbox.pending), '/admin/health'),
            tile('Outbox gave up', String(ops.outbox.dead), '/admin/health'),
            tile('Live connections', String(ops.live_connections)),
          ),
        ),
        el(
          'div',
          'grid-2',
          el(
            'section',
            'card',
            el('h2', 'section-title', 'Registrations, last 14 days'),
            lineChart(d.registrations_14d, 'Registrations per day'),
          ),
          el(
            'section',
            'card',
            el('h2', 'section-title', 'Top categories'),
            d.top_categories.length
              ? barChart(d.top_categories, 'Registrations by category')
              : pageStatus('empty', 'No registrations yet'),
          ),
        ),
        el('section', 'card', el('h2', 'section-title', 'Recent audit entries'), recent),
      );
      hydrateIcons(host);
    } catch (e) {
      if (first) host.replaceChildren(errorState(e, () => void load(true)));
    }
  }
  void load(true).then(() => (timer = setInterval(() => void load(false), 15_000)));
  return host;
}
