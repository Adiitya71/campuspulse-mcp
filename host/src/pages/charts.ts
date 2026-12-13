/**
 * Two small SVG charts for the admin dashboard, drawn by hand (no chart library): a line chart for a
 * single series over time (2px line, end-point marker, light grid, value of the last point labelled) and a
 * horizontal bar chart for categories (one hue, rounded data ends, labels beside bars). Each chart has a
 * text alternative: role="img" with a summary, and a data table inside <details> for keyboard and screen
 * reader users. Colours come from CSS variables so light and dark themes both work.
 */
import { el } from './kit.js';

const NS = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  text?: string,
): SVGElementTagNameMap[K] {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = text;
  return n;
}

function dataTable(head: [string, string], rows: Array<[string, number]>): HTMLElement {
  const t = el('table', 'table table-compact');
  t.append(el('thead', '', el('tr', '', el('th', '', head[0]), el('th', '', head[1]))));
  t.append(el('tbody', '', ...rows.map(([a, b]) => el('tr', '', el('td', '', a), el('td', '', String(b))))));
  return el('details', 'chart-data', el('summary', '', 'View as table'), t);
}

export function lineChart(points: Array<{ date: string; count: number }>, label: string): HTMLElement {
  const W = 640,
    H = 220,
    L = 34,
    R = 18,
    T = 14,
    B = 28;
  const max = Math.max(4, ...points.map((p) => p.count));
  const top = Math.ceil(max / 4) * 4;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, points.length - 1);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  svg.setAttribute('aria-label', `${label}. ${points.map((p) => `${p.date}: ${p.count}`).join('; ')}`);
  for (let g = 0; g <= 4; g++) {
    const v = (top / 4) * g;
    svg.append(
      s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }),
      s('text', { x: L - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' }, String(v)),
    );
  }
  points.forEach((p, i) => {
    if (i % 3 === 0 || i === points.length - 1)
      svg.append(s('text', { x: x(i), y: H - 8, class: 'axis', 'text-anchor': 'middle' }, p.date.slice(5)));
  });
  svg.append(
    s('polyline', { points: points.map((p, i) => `${x(i)},${y(p.count)}`).join(' '), class: 'line' }),
  );
  const last = points[points.length - 1];
  if (last) {
    svg.append(
      s('circle', { cx: x(points.length - 1), cy: y(last.count), r: 4.5, class: 'dot' }),
      s(
        'text',
        { x: x(points.length - 1) - 8, y: y(last.count) - 10, class: 'value', 'text-anchor': 'end' },
        String(last.count),
      ),
    );
  }
  points.forEach((p, i) => {
    const hit = s('circle', { cx: x(i), cy: y(p.count), r: 9, class: 'hit' });
    hit.append(s('title', {}, `${p.date}: ${p.count} registrations`));
    svg.append(hit);
  });
  return el(
    'figure',
    'chart-box',
    svg,
    dataTable(
      ['Date', 'Registrations'],
      points.map((p) => [p.date, p.count]),
    ),
  );
}

export function barChart(items: Array<{ category: string; count: number }>, label: string): HTMLElement {
  const W = 420,
    row = 34,
    H = Math.max(60, items.length * row + 8),
    L = 92;
  const max = Math.max(1, ...items.map((i) => i.count));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  svg.setAttribute('aria-label', `${label}. ${items.map((i) => `${i.category}: ${i.count}`).join('; ')}`);
  items.forEach((it, i) => {
    const yy = 6 + i * row;
    const w = Math.max(3, ((W - L - 40) * it.count) / max);
    svg.append(
      s('text', { x: L - 8, y: yy + 17, class: 'axis', 'text-anchor': 'end' }, it.category),
      s('rect', { x: L, y: yy + 4, width: w, height: 18, rx: 4, class: 'bar' }),
      s('text', { x: L + w + 6, y: yy + 17, class: 'value' }, String(it.count)),
    );
  });
  return el(
    'figure',
    'chart-box',
    svg,
    dataTable(
      ['Category', 'Registrations'],
      items.map((i) => [i.category, i.count]),
    ),
  );
}
