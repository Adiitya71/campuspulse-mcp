import '../shared/base.css';
import './styles.css';
import { startView, toolError } from '../shared/app.js';
import { clear, h, s, statusBox } from '../shared/dom.js';

interface Row {
  id: number;
  title: string;
  category: string;
  starts_at: string;
  capacity: number;
  registered: number;
  fill_rate: number;
  organizer: string;
}
interface Analytics {
  scope: 'own' | 'all';
  totals: { events: number; registrations: number; capacity: number; fill_rate: number };
  events: Row[];
  top_categories: Array<{ category: string; events: number; registrations: number }>;
}

const MAX_BARS = 15;
const root = document.getElementById('root')!;
const status = statusBox();
const title = h('h1', { text: 'Registration analytics' });
const kpis = h('div', { class: 'kpis' });
const chartPanel = h('section', { class: 'panel' });
const catPanel = h('section', { class: 'panel' });
const tip = h('div', { class: 'tooltip', role: 'tooltip' });
root.append(title, status.el, kpis, chartPanel, catPanel, tip);
status.set('loading', 'Waiting for analytics…');

/** Fill-rate status: icon + label always accompany the color (never color alone). */
function fillStatus(rate: number): { cls: string; icon: string; label: string } {
  if (rate >= 0.9) return { cls: 'st-crit', icon: '▲', label: 'Almost full' };
  if (rate >= 0.5) return { cls: 'st-warn', icon: '●', label: 'Filling' };
  return { cls: 'st-good', icon: '○', label: 'Plenty of seats' };
}
const pct = (x: number) => `${Math.round(x * 100)}%`;

function showTip(evt: MouseEvent | FocusEvent, lines: string[]): void {
  clear(tip);
  lines.forEach((l, i) => tip.append(i === 0 ? h('strong', { text: l }) : h('div', { text: l })));
  tip.style.display = 'block';
  const r = (evt.target as Element).getBoundingClientRect();
  const x = 'clientX' in evt ? evt.clientX : r.left + r.width / 2;
  const y = 'clientY' in evt ? evt.clientY : r.top;
  tip.style.left = `${Math.min(x + 12, innerWidth - 270)}px`;
  tip.style.top = `${y + 14}px`;
}
const hideTip = () => (tip.style.display = 'none');

/** Horizontal bars: registrations (blue) over a capacity track, sorted by fill rate. */
function barChart(rows: Row[]): SVGElement {
  const labelW = 190;
  const statusW = 120;
  const width = 640;
  const barW = width - labelW - statusW - 12;
  const rowH = 26;
  const height = rows.length * rowH + 8;
  const svg = s('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width: '100%',
    role: 'img',
    'aria-label': `Registrations per event, ${rows.length} events`,
  });
  rows.forEach((r, i) => {
    const y = i * rowH + 4;
    const st = fillStatus(r.fill_rate);
    const w = Math.max(r.registered > 0 ? 4 : 0, Math.round(barW * Math.min(1, r.fill_rate)));
    const short = r.title.length > 26 ? r.title.slice(0, 25) + '…' : r.title;
    const g = s(
      'g',
      {
        class: 'row',
        tabindex: 0,
        'aria-label': `${r.title}: ${r.registered} of ${r.capacity} registered, ${pct(r.fill_rate)}`,
      },
      s('rect', { class: 'hit', x: 0, y: y - 2, width, height: rowH }),
      s('text', { x: labelW - 8, y: y + 14, 'text-anchor': 'end' }, short),
      s('rect', { class: 'track', x: labelW, y: y + 4, width: barW, height: 12, rx: 4 }),
      s('rect', { class: 'bar', x: labelW, y: y + 4, width: w, height: 12, rx: 4 }),
      s('text', { class: 'sub', x: labelW + barW + 8, y: y + 14 }, `${r.registered}/${r.capacity}`),
      s('text', { class: st.cls, x: labelW + barW + 62, y: y + 14 }, st.icon),
      s('text', { class: 'sub', x: labelW + barW + 80, y: y + 14 }, pct(r.fill_rate)),
    );
    const lines = [
      r.title,
      `${r.registered} of ${r.capacity} registered (${pct(r.fill_rate)})`,
      `${st.icon} ${st.label}`,
      `${r.category} · by ${r.organizer}`,
    ];
    g.addEventListener('mousemove', (e) => showTip(e as MouseEvent, lines));
    g.addEventListener('focus', (e) => showTip(e as FocusEvent, lines));
    g.addEventListener('mouseleave', hideTip);
    g.addEventListener('blur', hideTip);
    svg.append(g);
  });
  return svg;
}

function categoryChart(cats: Analytics['top_categories']): SVGElement {
  const max = Math.max(1, ...cats.map((c) => c.registrations));
  const width = 640;
  const labelW = 110;
  const barW = width - labelW - 90;
  const rowH = 24;
  const svg = s('svg', {
    viewBox: `0 0 ${width} ${cats.length * rowH + 8}`,
    width: '100%',
    role: 'img',
    'aria-label': 'Registrations by category',
  });
  cats.forEach((c, i) => {
    const y = i * rowH + 4;
    svg.append(
      s(
        'g',
        {},
        s('text', { x: labelW - 8, y: y + 13, 'text-anchor': 'end' }, c.category),
        s('rect', {
          class: 'bar',
          x: labelW,
          y: y + 3,
          width: Math.max(4, Math.round((barW * c.registrations) / max)),
          height: 12,
          rx: 4,
        }),
        s(
          'text',
          { class: 'sub', x: labelW + Math.round((barW * c.registrations) / max) + 8, y: y + 13 },
          `${c.registrations} (${c.events} events)`,
        ),
      ),
    );
  });
  return svg;
}

function table(rows: Row[]): HTMLElement {
  const tbody = h('tbody');
  rows.forEach((r) =>
    tbody.append(
      h(
        'tr',
        {},
        h('td', { text: r.title }),
        h('td', { text: r.category }),
        h('td', { class: 'num', text: String(r.registered) }),
        h('td', { class: 'num', text: String(r.capacity) }),
        h('td', { class: 'num', text: `${fillStatus(r.fill_rate).icon} ${pct(r.fill_rate)}` }),
      ),
    ),
  );
  return h(
    'table',
    {},
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { text: 'Event' }),
        h('th', { text: 'Category' }),
        h('th', { class: 'num', text: 'Registered' }),
        h('th', { class: 'num', text: 'Capacity' }),
        h('th', { class: 'num', text: 'Fill' }),
      ),
    ),
    tbody,
  );
}

function render(a: Analytics): void {
  title.textContent =
    a.scope === 'all' ? 'Registration analytics: all events' : 'Registration analytics: your events';
  status.set('info', '');
  clear(kpis);
  const kpi = (v: string, l: string) =>
    h('div', { class: 'kpi' }, h('div', { class: 'v', text: v }), h('div', { class: 'l', text: l }));
  kpis.append(
    kpi(String(a.totals.events), 'Events'),
    kpi(String(a.totals.registrations), 'Registrations'),
    kpi(String(a.totals.capacity), 'Total seats'),
    kpi(pct(a.totals.fill_rate), 'Overall fill rate'),
  );

  clear(chartPanel);
  clear(catPanel);
  if (!a.events.length) {
    chartPanel.append(h('div', { class: 'empty', text: 'No events in this range.' }));
    return;
  }
  const rows = [...a.events].sort((x, y) => y.fill_rate - x.fill_rate || y.registered - x.registered);
  const shown = rows.slice(0, MAX_BARS);
  let tableView = false;
  const toggle = h('button', { text: 'Show table', 'aria-pressed': 'false' });
  const body = h('div');
  const draw = () => {
    clear(body);
    body.append(tableView ? table(rows) : barChart(shown));
    toggle.textContent = tableView ? 'Show chart' : 'Show table';
    toggle.setAttribute('aria-pressed', String(tableView));
  };
  toggle.addEventListener('click', () => {
    tableView = !tableView;
    draw();
  });
  chartPanel.append(
    h(
      'div',
      { class: 'row', style: undefined },
      h('h2', {
        text: `Registrations per event${rows.length > MAX_BARS ? ` (top ${MAX_BARS} by fill rate of ${rows.length})` : ''}`,
      }),
      toggle,
    ),
    h(
      'div',
      { class: 'row status-legend' },
      h('span', { text: '○ Plenty of seats (<50%)' }),
      h('span', { text: '● Filling (50–89%)' }),
      h('span', { text: '▲ Almost full (≥90%)' }),
    ),
    body,
  );
  draw();
  catPanel.append(h('h2', { text: 'Top categories' }), categoryChart(a.top_categories));
}

startView('dashboard', {
  onInput: () => status.set('loading', 'Loading analytics…'),
  onResult(r) {
    const err = toolError(r);
    if (err) return status.set('error', err.message);
    const a = r.structuredContent as Analytics | undefined;
    if (!a?.totals) return status.set('error', 'Unexpected data from the server.');
    render(a);
  },
  onConnectError: () => status.set('error', 'Not connected to a host.'),
});
