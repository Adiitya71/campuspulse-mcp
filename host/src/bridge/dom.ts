/**
 * DOM helpers for the host page. All dynamic text goes through textContent: there is no helper
 * that sets innerHTML, so server, model and view data can never become markup.
 */
import { createElement } from 'lucide';
import { ICONS, type IconName } from './icons.js';

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing from index.html`);
  return e as T;
};

type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const c of children) if (c) e.append(c);
  return e;
}

export function button(cls: string, label: string, ...children: Child[]): HTMLButtonElement {
  const b = el('button', cls, ...children);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

/** Lucide icon (1.5px stroke), decorative unless a label is given. */
export function icon(name: IconName, size = 18): SVGElement {
  const svg = createElement(ICONS[name], {
    width: size,
    height: size,
    'stroke-width': 1.5,
    'aria-hidden': 'true',
    class: `icon icon-${name}`,
  });
  return svg;
}

/** Replaces every <i data-icon="name"> placeholder in static markup with its SVG. */
export function hydrateIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('i[data-icon]').forEach((i) => {
    const name = i.dataset.icon as IconName;
    if (!ICONS[name]) return;
    const svg = icon(name, Number(i.dataset.size ?? 18));
    if (i.className) svg.classList.add(...i.classList);
    i.replaceWith(svg);
  });
}

/** True when the user asked the OS for less motion. */
export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Runs a DOM change inside a View Transition where supported (and motion is allowed). */
export function transition(update: () => void): void {
  type VT = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
  const d = document as Document & { startViewTransition?: (cb: () => void) => VT };
  if (d.startViewTransition && !reducedMotion()) {
    const t = d.startViewTransition(update);
    // Starting a transition while one runs skips the first and rejects its promises ("Transition was
    // skipped"). The DOM update still ran, so the rejection is expected, not an error.
    for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => undefined);
  } else update();
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? '⌘' : 'Ctrl';

/** True if a key event happened while typing in a text field (single-key shortcuts must not fire). */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

/**
 * Syntax-highlighted JSON as DOM nodes (spans with textContent), for the inspector and tool steps.
 */
export function jsonView(value: unknown): HTMLPreElement {
  const pre = el('pre', 'json');
  const text = JSON.stringify(value, null, 2) ?? 'undefined';
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) pre.append(text.slice(last, m.index));
    const cls = m[1] ? (m[2] ? 'j-key' : 'j-str') : m[3] ? 'j-lit' : 'j-num';
    pre.append(el('span', cls, m[1] ?? m[0]));
    if (m[2]) pre.append(m[2]);
    last = re.lastIndex;
  }
  if (last < text.length) pre.append(text.slice(last));
  return pre;
}

export const initials = (name: string): string =>
  name
    .replace(/^(Dr|Prof)\.?\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

export const firstName = (name: string): string =>
  name.replace(/^(Dr|Prof)\.?\s+/i, '').split(' ')[0] ?? name;
