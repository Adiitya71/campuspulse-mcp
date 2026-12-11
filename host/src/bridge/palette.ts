/**
 * Command palette (Cmd/Ctrl+K): fuzzy search over example prompts, the current user's MCP tools,
 * users (switch role), theme and panels. Keyboard only: arrows, Enter, Escape. Shows shortcuts.
 */
import { send } from './chat.js';
import { COMMANDS, fill } from './composer.js';
import { $, el, icon, initials, MOD } from './dom.js';
import { TOOL_ICONS, type IconName } from './icons.js';
import { toggleDock } from './inspector.js';
import { state, SUGGESTIONS, TOOL_PROMPTS } from './state.js';
import { setThemePref } from './theme.js';

export interface Action {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon?: IconName;
  avatar?: string;
  shortcut?: string;
  run(): void;
}
interface Hooks {
  switchUser(id: number): void;
  openSettings(): void;
  toggleRail(): void;
  newChat(): void;
}

const dialog = $<HTMLDialogElement>('palette');
const input = $<HTMLInputElement>('palette-input');
const list = $('palette-list');
let hooks: Hooks;
let results: Array<{ a: Action; hits: number[] }> = [];
let index = 0;

function actions(): Action[] {
  const out: Action[] = [];
  for (const [p, d, ic] of SUGGESTIONS[state.role])
    out.push({
      id: `p:${p}`,
      group: 'Ask',
      label: p,
      detail: d,
      icon: ic as IconName,
      run: () => void send(p),
    });
  for (const c of COMMANDS.filter((c) => !c.roles || c.roles.includes(state.role)))
    out.push({
      id: `c:${c.name}`,
      group: 'Commands',
      label: `/${c.name} ${c.args}`.trim(),
      detail: c.hint,
      icon: c.icon,
      run: () => fill(`/${c.name} `),
    });
  for (const t of state.tools)
    out.push({
      id: `t:${t.name}`,
      group: 'Tools',
      label: t.name,
      detail: t.title ?? t.description,
      icon: TOOL_ICONS[t.name] ?? 'wrench',
      run: () => fill(TOOL_PROMPTS[t.name] ?? `Use ${t.name}`),
    });
  for (const u of state.cfg?.users ?? [])
    if (u.id !== state.user?.id)
      out.push({
        id: `u:${u.id}`,
        group: 'Switch user',
        label: u.name,
        detail: u.role,
        avatar: initials(u.name),
        run: () => hooks.switchUser(u.id),
      });
  out.push(
    {
      id: 'th:light',
      group: 'Theme',
      label: 'Light theme',
      icon: 'sun',
      shortcut: 'T',
      run: () => setThemePref('light'),
    },
    {
      id: 'th:dark',
      group: 'Theme',
      label: 'Dark theme',
      icon: 'moon',
      shortcut: 'T',
      run: () => setThemePref('dark'),
    },
    {
      id: 'th:system',
      group: 'Theme',
      label: 'Use system theme',
      icon: 'monitor',
      run: () => setThemePref('system'),
    },
    {
      id: 'pn:inspector',
      group: 'Panels',
      label: 'Toggle protocol inspector',
      icon: 'terminal',
      shortcut: 'I',
      run: toggleDock,
    },
    {
      id: 'pn:rail',
      group: 'Panels',
      label: 'Expand or collapse navigation',
      icon: 'panel',
      shortcut: '[',
      run: () => hooks.toggleRail(),
    },
    {
      id: 'pn:settings',
      group: 'Panels',
      label: 'Settings and shortcuts',
      icon: 'settings',
      shortcut: '?',
      run: () => hooks.openSettings(),
    },
    {
      id: 'pn:new',
      group: 'Panels',
      label: 'New conversation',
      icon: 'message',
      shortcut: 'N',
      run: () => hooks.newChat(),
    },
  );
  return out;
}

/** Subsequence match; scores word starts and consecutive letters. Returns matched indices or null. */
export function fuzzy(query: string, text: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return null;
    const wordStart = at === 0 || /[\s_/#-]/.test(t[at - 1]!);
    score +=
      (wordStart ? 6 : 1) +
      (hits.length && hits[hits.length - 1] === at - 1 ? 4 : 0) -
      Math.min(at - ti, 5) * 0.2;
    hits.push(at);
    ti = at + 1;
  }
  return { score: score - t.length * 0.01, hits };
}

function highlighted(text: string, hits: number[]): DocumentFragment {
  const f = document.createDocumentFragment();
  const set = new Set(hits);
  let buf = '';
  let inHit = false;
  const flush = () => {
    if (buf) f.append(inHit ? el('mark', '', buf) : buf);
    buf = '';
  };
  [...text].forEach((ch, i) => {
    if (set.has(i) !== inHit) {
      flush();
      inHit = set.has(i);
    }
    buf += ch;
  });
  flush();
  return f;
}

function render(): void {
  const q = input.value.trim();
  const scored = actions()
    .map((a) => {
      const m = fuzzy(q, a.label);
      const d = m ? null : a.detail ? fuzzy(q, a.detail) : null;
      return m ? { a, hits: m.hits, score: m.score } : d ? { a, hits: [], score: d.score - 3 } : null;
    })
    .filter((x): x is { a: Action; hits: number[]; score: number } => !!x);
  if (q) {
    // Best match first, but keep each section together (one heading per group, groups ordered by best match).
    scored.sort((x, y) => y.score - x.score);
    const best = new Map<string, number>();
    for (const r of scored) best.set(r.a.group, Math.max(best.get(r.a.group) ?? -Infinity, r.score));
    const order = [...best.keys()].sort((x, y) => best.get(y)! - best.get(x)!);
    scored.sort((x, y) => order.indexOf(x.a.group) - order.indexOf(y.a.group)); // stable: keeps score order within a group
  }
  results = scored;
  if (q) results = results.slice(0, 40);
  index = Math.min(index, Math.max(0, results.length - 1));
  list.textContent = '';
  if (!results.length) {
    list.append(el('li', 'palette-empty', `No results for “${q}”`));
    input.removeAttribute('aria-activedescendant');
    return;
  }
  let group = '';
  results.forEach(({ a, hits }, i) => {
    if (a.group !== group) {
      group = a.group;
      const g = el('li', 'palette-group', group);
      g.setAttribute('role', 'presentation');
      list.append(g);
    }
    const li = el(
      'li',
      'palette-item',
      a.avatar
        ? el('span', 'avatar xs', a.avatar)
        : el('span', 'palette-icon', icon(a.icon ?? 'sparkles', 16)),
      el('span', 'palette-label', highlighted(a.label, hits)),
      a.detail ? el('span', 'palette-detail', a.detail) : null,
      a.shortcut ? el('kbd', '', a.shortcut) : null,
    );
    li.id = `pal-${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === index));
    li.addEventListener('click', () => choose(i));
    li.addEventListener('mousemove', () => {
      if (index !== i) move(i - index);
    });
    list.append(li);
  });
  input.setAttribute('aria-activedescendant', `pal-${index}`);
}

function move(d: number): void {
  if (!results.length) return;
  index = (index + d + results.length) % results.length;
  list
    .querySelectorAll('[role=option]')
    .forEach((li, i) => li.setAttribute('aria-selected', String(i === index)));
  input.setAttribute('aria-activedescendant', `pal-${index}`);
  document.getElementById(`pal-${index}`)?.scrollIntoView({ block: 'nearest' });
}

function choose(i: number): void {
  const r = results[i];
  if (!r) return;
  closePalette();
  r.a.run();
}

export function openPalette(): void {
  if (dialog.open) return;
  input.value = '';
  index = 0;
  render();
  dialog.showModal();
  input.focus();
}
export function closePalette(): void {
  if (dialog.open) dialog.close();
}

export function initPalette(h: Hooks): void {
  hooks = h;
  $('palette-hint').textContent = `${MOD} K`;
  input.addEventListener('input', () => {
    index = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(index);
    }
  });
  // Click on the backdrop closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closePalette();
  });
}
