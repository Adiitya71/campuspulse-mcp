/**
 * Tiny DOM builder. All dynamic text goes through `textContent`; there is deliberately
 * no way to set innerHTML, so untrusted event data can never become markup.
 */
type Attrs = Record<string, string | number | boolean | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs & { class?: string; text?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'text') el.textContent = String(v);
    else if (k === 'class') el.className = String(v);
    else if (/^on/i.test(k) || k === 'style' || k === 'srcdoc' || k === 'innerHTML')
      throw new Error(`attribute ${k} not allowed`);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** SVG element builder (numeric/text attributes only; text via textContent). */
export function s(
  tag: string,
  attrs: Record<string, string | number> = {},
  ...children: Array<Node | string>
): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (/^on/i.test(k) || k === 'href') throw new Error(`attribute ${k} not allowed`);
    el.setAttribute(k, String(v));
  }
  for (const c of children) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/** Formats an ISO instant in the campus time zone. */
export function fmtTime(iso: string, tz: string | undefined, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', ...opts }).format(new Date(iso));
}

/** Local {date, hour} of an instant in a time zone. */
export function localParts(iso: string, tz: string | undefined): { date: string; hour: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) + Number(p.minute) / 60 };
}

/** A status line region announced to screen readers. */
export function statusBox(): {
  el: HTMLElement;
  set(kind: 'info' | 'ok' | 'error' | 'loading', msg: string): void;
} {
  const el = h('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
  return {
    el,
    set(kind, msg) {
      el.className = `status status-${kind}`;
      el.textContent = msg;
    },
  };
}
