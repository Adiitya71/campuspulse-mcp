/**
 * Analytics view (ui://campuspulse/dashboard.html) for event_analytics (organizers: own events,
 * admins: all). KPI tiles with animated numbers and sparklines, a registrations-over-time area chart
 * (hover/keyboard crosshair), registrations per category, and the top events table.
 * Pure SVG, no chart library; every chart has role="img" + a label and a data-table fallback.
 */
import '../shared/kit.css';
import './styles.css';
import { startView, toolError, type CallToolResult } from '../shared/app.js';
import { h, s } from '../shared/dom.js';
import { catColor, countUp, cssVar, emptyState, errorState, meter } from '../shared/kit.js';

interface Row {
  id: number;
  title: string;
  category: string;
  starts_at: string;
  capacity: number;
  registered: number;
  fill_rate: number;
}
interface Analytics {
  scope: 'own' | 'all';
  totals: { events: number; registrations: number; capacity: number; fill_rate: number };
  events: Row[];
  top_categories: Array<{ category: string; events: number; registrations: number }>;
  timeline: Array<{ date: string; registrations: number }>;
}

const root = document.getElementById('root')!;
root.replaceChildren(h('div', { class: 'skel', 'aria-label': 'Loading analytics' }));
startView('dashboard', {
  onResult: (r) => render(r),
  onConnectError: () => root.replaceChildren(errorState('Not connected', 'This view needs a host.')),
});

const pct = (x: number) => `${Math.round(x * 100)}%`;
const day = (d: string, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${d}T12:00:00Z`));

/** Small sparkline (area + line) for a KPI tile. */
function spark(vals: number[]): SVGElement {
  const w = 120;
  const hgt = 32;
  const max = Math.max(...vals, 1);
  const min = Math.min(...vals); // trend shape, not absolute scale
  const pts = vals.map((v, i) => [
    (i / Math.max(1, vals.length - 1)) * w,
    hgt - 2 - ((v - min) / (max - min || 1)) * (hgt - 4),
  ]);
  const line = pts.map((p) => p.join(',')).join(' ');
  return s(
    'svg',
    { class: 'spark', viewBox: `0 0 ${w} ${hgt}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('polygon', { class: 'spark-a', points: `0,${hgt} ${line} ${w},${hgt}` }),
    s('polyline', { class: 'spark-l', points: line }),
  );
}

function tile(
  label: string,
  value: number,
  fmt: (n: number) => string,
  sub: string,
  series: number[],
): HTMLElement {
  const num = h('div', { class: 'kpi-v', text: fmt(0) });
  countUp(num, value, fmt);
  return h(
    'div',
    { class: 'card kpi' },
    h('div', { class: 'muted kpi-l', text: label }),
    num,
    h('div', { class: 'muted kpi-s', text: sub }),
    spark(series),
  );
}

/** Registrations per day: area chart with gridlines, weekly ticks and a crosshair tooltip. */
function areaChart(tl: Analytics['timeline']): HTMLElement {
  const wrap = h('div', { class: 'chart' });
  const tip = h('div', { class: 'tip', role: 'status', 'aria-live': 'polite' });
  const draw = () => {
    const W = Math.max(280, wrap.clientWidth || 600);
    const H = 200;
    const L = 32;
    const B = 22;
    const max = Math.max(4, ...tl.map((d) => d.registrations));
    const nice = Math.ceil(max / 4) * 4;
    const x = (i: number) => L + (i / (tl.length - 1)) * (W - L - 8);
    const y = (v: number) => 8 + (1 - v / nice) * (H - B - 8);
    const line = tl.map((d, i) => `${x(i)},${y(d.registrations)}`).join(' ');
    const total = tl.reduce((a, d) => a + d.registrations, 0);
    const svg = s('svg', {
      viewBox: `0 0 ${W} ${H}`,
      width: W,
      height: H,
      role: 'img',
      'aria-label': `Registrations per day over the last ${tl.length} days: ${total} in total, peak ${max} on one day.`,
    });
    const defs = s(
      'defs',
      {},
      s(
        'linearGradient',
        { id: 'ag', x1: 0, x2: 0, y1: 0, y2: 1 },
        s('stop', { offset: '0', class: 'g0' }),
        s('stop', { offset: '1', class: 'g1' }),
      ),
    );
    svg.append(defs);
    for (const v of [0, nice / 2, nice])
      svg.append(
        s('line', { class: 'grid', x1: L, x2: W - 8, y1: y(v), y2: y(v) }),
        s('text', { class: 'ax', x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v)),
      );
    tl.forEach((d, i) => {
      if ((tl.length - 1 - i) % 7 === 0)
        svg.append(s('text', { class: 'ax', x: x(i), y: H - 6, 'text-anchor': 'middle' }, day(d.date)));
    });
    svg.append(
      s('polygon', { class: 'area', points: `${x(0)},${y(0)} ${line} ${x(tl.length - 1)},${y(0)}` }),
      s('polyline', { class: 'line', points: line }),
    );
    const cross = s('line', { class: 'cross', y1: 8, y2: H - B, x1: -9, x2: -9 });
    const dot = s('circle', { class: 'dot', r: 4, cx: -9, cy: -9 });
    const hit = s('rect', {
      x: L,
      y: 0,
      width: W - L,
      height: H - B,
      class: 'hit',
      tabindex: 0,
      role: 'group',
      'aria-label': 'Chart: use the arrow keys to read each day',
    });
    svg.append(cross, dot, hit);
    let cur = tl.length - 1;
    const show = (i: number) => {
      cur = Math.max(0, Math.min(tl.length - 1, i));
      const d = tl[cur]!;
      for (const [k, v] of [
        ['x1', x(cur)],
        ['x2', x(cur)],
      ] as const)
        cross.setAttribute(k, String(v));
      dot.setAttribute('cx', String(x(cur)));
      dot.setAttribute('cy', String(y(d.registrations)));
      tip.textContent = `${day(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}: ${d.registrations} registration${d.registrations === 1 ? '' : 's'}`;
      cssVar(tip, 'left', `${Math.min(x(cur), W - 150)}px`);
      tip.classList.add('on');
    };
    const hide = () => {
      tip.classList.remove('on');
      cross.setAttribute('x1', '-9');
      cross.setAttribute('x2', '-9');
      dot.setAttribute('cx', '-9');
    };
    hit.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      show(Math.round((((e.clientX - r.left) * (W / r.width) - L) / (W - L - 8)) * (tl.length - 1)));
    });
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('focus', () => show(cur));
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', (e) => {
      const k = (e as KeyboardEvent).key;
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        show(cur + (k === 'ArrowRight' ? 1 : -1));
      }
    });
    wrap.replaceChildren(svg, tip);
  };
  requestAnimationFrame(draw);
  let t: ReturnType<typeof setTimeout>;
  new ResizeObserver(() => {
    clearTimeout(t);
    t = setTimeout(draw, 120);
  }).observe(wrap);
  return wrap;
}

function table(caption: string, head: string[], rows: Array<Array<string | Node>>): HTMLTableElement {
  return h(
    'table',
    {},
    h('caption', { class: 'sr-only', text: caption }),
    h('thead', {}, h('tr', {}, ...head.map((x) => h('th', { scope: 'col', text: x })))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
  );
}

function dataTable(tl: Analytics['timeline']): HTMLElement {
  return h(
    'details',
    { class: 'data' },
    h('summary', { text: 'View chart data as a table' }),
    table(
      'Registrations per day',
      ['Date', 'Registrations'],
      tl.map((d) => [
        day(d.date, { weekday: 'short', day: 'numeric', month: 'short' }),
        String(d.registrations),
      ]),
    ),
  );
}

function catBars(cats: Analytics['top_categories']): HTMLElement {
  const max = Math.max(1, ...cats.map((c) => c.registrations));
  const list = h('div', {
    class: 'bars',
    role: 'img',
    'aria-label': `Registrations by category: ${cats.map((c) => `${c.category} ${c.registrations}`).join(', ')}`,
  });
  for (const c of cats) {
    const dot = h('i', { class: 'dot' });
    cssVar(dot, '--c', catColor(c.category));
    const m = meter(
      c.registrations / max,
      catColor(c.category),
      `${c.category}: ${c.registrations} registrations`,
    );
    m.setAttribute('aria-hidden', 'true');
    list.append(
      h(
        'div',
        { class: 'bar' },
        h('span', { class: 'bar-l' }, dot, c.category),
        m,
        h('span', { class: 'bar-v', text: `${c.registrations} · ${c.events} ev` }),
      ),
    );
  }
  return list;
}

function render(r: CallToolResult): void {
  const err = toolError(r);
  if (err) {
    const rbac = err.code === 'FORBIDDEN' || /not allowed|organizer|admin/i.test(err.message);
    return void root.replaceChildren(
      errorState(rbac ? 'Analytics is for organizers and admins' : 'Could not load analytics', err.message),
    );
  }
  const a = r.structuredContent as Analytics | undefined;
  if (!a?.totals)
    return void root.replaceChildren(
      errorState('Unexpected data', 'The server sent a result this view does not understand.'),
    );
  if (!a.events.length)
    return void root.replaceChildren(
      h('h1', { text: 'Registration analytics' }),
      emptyState('No events in this range', 'Try a wider date range.'),
    );

  const tl = a.timeline ?? [];
  const daily = tl.map((d) => d.registrations);
  const inWindow = daily.reduce((x, y) => x + y, 0);
  const base = a.totals.registrations - inWindow;
  let acc = base;
  const cumulative = daily.map((v) => (acc += v));
  const cap = a.totals.capacity || 1;
  const top = [...a.events].sort((x, y) => y.fill_rate - x.fill_rate).slice(0, 8);

  root.replaceChildren(
    h(
      'div',
      { class: 'head' },
      h(
        'div',
        {},
        h('h1', { text: 'Registration analytics' }),
        h('span', {
          class: 'muted',
          text: `${a.scope === 'all' ? 'All campus events' : 'Your events'} · last ${tl.length} days`,
        }),
      ),
      h('span', { class: 'badge b-info', text: a.scope === 'all' ? 'Admin view' : 'Organizer view' }),
    ),
    h(
      'div',
      { class: 'kpis' },
      tile(
        'Registrations',
        a.totals.registrations,
        (n) => Math.round(n).toLocaleString(),
        `${inWindow} in the last ${tl.length} days`,
        daily,
      ),
      tile(
        'Fill rate',
        a.totals.fill_rate,
        (n) => `${(n * 100).toFixed(1)}%`,
        `${a.totals.registrations.toLocaleString()} of ${a.totals.capacity.toLocaleString()} seats`,
        cumulative.map((c) => c / cap),
      ),
      tile(
        'Events',
        a.totals.events,
        (n) => String(Math.round(n)),
        `${a.top_categories.length} categories`,
        a.top_categories.map((c) => c.events),
      ),
      tile(
        'Seats left',
        a.totals.capacity - a.totals.registrations,
        (n) => Math.round(n).toLocaleString(),
        'across these events',
        cumulative.map((c) => cap - c),
      ),
    ),
    h(
      'section',
      { class: 'card pad' },
      h('h2', { text: 'Registrations over time' }),
      areaChart(tl),
      dataTable(tl),
    ),
    h(
      'div',
      { class: 'two' },
      h('section', { class: 'card pad' }, h('h2', { text: 'By category' }), catBars(a.top_categories)),
      h(
        'section',
        { class: 'card pad' },
        h('h2', { text: 'Top events by fill rate' }),
        table(
          'Top events by fill rate',
          ['Event', 'Seats', 'Fill'],
          top.map((e) => {
            const d = h('i', { class: 'dot' });
            cssVar(d, '--c', catColor(e.category));
            return [
              h('span', { class: 'ev' }, d, h('span', { text: e.title })),
              `${e.registered}/${e.capacity}`,
              h(
                'span',
                { class: 'fill' },
                meter(
                  e.fill_rate,
                  e.fill_rate >= 1 ? 'var(--danger)' : 'var(--k-accent)',
                  `${pct(e.fill_rate)} full`,
                ),
                pct(e.fill_rate),
              ),
            ];
          }),
        ),
      ),
    ),
  );
}
