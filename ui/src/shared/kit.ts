/** View kit helpers: toasts, animated numbers, meters, states and a few icons. All text via textContent. */
import { h, s } from './dom.js';

const reduced = (): boolean => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Lucide-style icon paths (24x24, stroke): a handful, inlined to keep each view small. */
const PATHS = {
  cal: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  pin: 'M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  back: 'M19 12H5M12 19l-7-7 7-7',
  drop: 'M12 22a7 7 0 0 0 7-7c0-4-7-13-7-13S5 11 5 15a7 7 0 0 0 7 7z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  // weather chip (Lucide: cloud, cloud-rain, cloud-off, house as the "roof" for indoor venues; snowflake simplified)
  cloud: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9',
  'cloud-rain': [
    'M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242',
    'M16 14v6',
    'M8 14v6',
    'M12 16v6',
  ],
  snowflake: 'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 3.5l3 2.5 3-2.5M9 20.5l3-2.5 3 2.5',
  roof: [
    'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8',
    'M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  ],
} as const;
export type IconKey = keyof typeof PATHS;
export function ico(name: IconKey, size = 16): SVGElement {
  return s(
    'svg',
    { class: 'ic', width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    ...[PATHS[name]].flat().map((d) => s('path', { d })),
  );
}

/** CSS colour of an event category (validated palette in tokens.css). */
export const catColor = (c: string): string => `var(--cat-${c}, var(--k-fg3))`;

/** Sets a custom property via the CSSOM (allowed by the view CSP; no style attributes in markup). */
export function cssVar(el: HTMLElement | SVGElement, name: string, value: string): void {
  el.style.setProperty(name, value);
}

let toastBox: HTMLElement | null = null;
/** A short-lived toast inside the view; announced politely to screen readers. */
export function toast(msg: string, kind: 'ok' | 'err' | 'info' = 'ok'): void {
  if (!toastBox) {
    toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastBox);
  }
  const t = h('div', { class: 'toast', text: msg });
  cssVar(t, '--c', kind === 'ok' ? 'var(--success)' : kind === 'err' ? 'var(--danger)' : 'var(--info)');
  toastBox.append(t);
  setTimeout(() => t.remove(), 3500);
}

/** Animates a number from 0 to `to` (instant with reduced motion). */
export function countUp(
  el: HTMLElement,
  to: number,
  fmt: (n: number) => string = (n) => Math.round(n).toLocaleString(),
): void {
  if (reduced()) {
    el.textContent = fmt(to);
    return;
  }
  const t0 = performance.now();
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / 700);
    el.textContent = fmt(to * (1 - (1 - p) ** 3));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A horizontal meter (0..1) that animates to its value. */
export function meter(frac: number, color: string, label: string): HTMLElement {
  const fill = h('i');
  const m = h(
    'div',
    {
      class: 'meter',
      role: 'meter',
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      'aria-valuenow': Math.round(frac * 100),
      'aria-label': label,
    },
    fill,
  );
  cssVar(m, '--c', color);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => cssVar(fill, 'width', `${Math.max(0, Math.min(1, frac)) * 100}%`)),
  );
  return m;
}

/** Seat colour: green, amber under 20% left, red when full. */
export const seatColor = (left: number, cap: number): string =>
  left <= 0 ? 'var(--danger)' : left / cap < 0.2 ? 'var(--warn)' : 'var(--success)';

export function emptyState(title: string, hint: string): HTMLElement {
  return h(
    'div',
    { class: 'state' },
    ico('search', 22),
    h('strong', { text: title }),
    h('span', { text: hint }),
  );
}
export function errorState(title: string, msg: string, retry?: () => void): HTMLElement {
  const box = h(
    'div',
    { class: 'state err', role: 'alert' },
    ico('lock', 22),
    h('strong', { text: title }),
    h('span', { text: msg }),
  );
  if (retry) {
    const b = h('button', { class: 'btn', text: 'Try again' });
    b.addEventListener('click', retry);
    box.append(b);
  }
  return box;
}
