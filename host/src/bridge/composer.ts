/**
 * Composer: auto-growing textarea (Enter sends, Shift+Enter adds a line), quick chips that add
 * context to the message, a role-based hint, and slash commands (/events, /register, /analytics,
 * /weather) with a keyboard-navigable menu.
 */
import { send } from './chat.js';
import { $, el, icon, MOD } from './dom.js';
import type { IconName } from './icons.js';
import { state, type Role } from './state.js';
import { toast } from './toast.js';

const input = $<HTMLTextAreaElement>('input');
const sendBtn = $<HTMLButtonElement>('send');
const menu = $('slash-menu');
const quick = $('quick');

interface Command {
  name: string;
  args: string;
  hint: string;
  icon: IconName;
  roles?: Role[];
  /** Turns "/cmd rest" into the natural-language message sent to the model. */
  toPrompt(rest: string): string | null;
}
export const COMMANDS: Command[] = [
  {
    name: 'events',
    args: '[filter]',
    hint: 'Search events, e.g. /events tech this week',
    icon: 'calendar',
    toPrompt: (r) => (r ? `Show ${/\bevents?\b/i.test(r) ? r : `${r} events`}` : 'Show upcoming events'),
  },
  {
    name: 'mine',
    args: '',
    hint: 'Your registered events, with Cancel buttons',
    icon: 'calendar-check',
    toPrompt: () => 'Show my registered events',
  },
  {
    name: 'register',
    args: '<event # or name>',
    hint: 'Register for an event, e.g. /register 13',
    icon: 'ticket',
    toPrompt: (r) =>
      !r
        ? null
        : /^#?\d+$/.test(r)
          ? `Register me for event #${r.replace('#', '')}`
          : `Register me for the ${r}`,
  },
  {
    name: 'analytics',
    args: '',
    hint: 'Registration dashboard (organizers and admins)',
    icon: 'chart',
    roles: ['organizer', 'admin'],
    toPrompt: (r) => `Show registration analytics${r ? ` ${r}` : ''}`,
  },
  {
    name: 'weather',
    args: '<event #>',
    hint: 'Forecast and outdoor risk for an event, e.g. /weather 13',
    icon: 'sun',
    toPrompt: (r) =>
      /^#?\d+$/.test(r) ? `What's the weather for event #${r.replace('#', '')}? Tell me about it.` : null,
  },
];
const available = () => COMMANDS.filter((c) => !c.roles || c.roles.includes(state.role));

/** Quick chips: toggles that add context ("Tech", "This week", "Free seats") to the next message. */
const CHIPS: Array<[string, string, IconName]> = [
  ['tech', 'Tech', 'zap'],
  ['this week', 'This week', 'calendar'],
  ['with free seats', 'Free seats', 'ticket'],
];

function compose(text: string): string | null {
  const t = text.trim();
  const picked = [...quick.querySelectorAll<HTMLButtonElement>('[aria-pressed="true"]')].map(
    (b) => b.dataset.add!,
  );
  if (t.startsWith('/')) {
    const [, name = '', rest = ''] = /^\/(\S*)\s*([\s\S]*)$/.exec(t) ?? [];
    const cmd = available().find((c) => c.name === name.toLowerCase());
    if (!cmd) {
      toast(
        `Unknown command /${name}. Try ${available()
          .map((c) => `/${c.name}`)
          .join(', ')}.`,
        'error',
      );
      return null;
    }
    const prompt = cmd.toPrompt([rest.trim(), ...picked].filter(Boolean).join(' '));
    if (!prompt) toast(`Usage: /${cmd.name} ${cmd.args}`, 'info');
    return prompt;
  }
  if (!t && !picked.length) return null;
  if (!t) {
    const cat = picked.includes('tech') ? 'tech ' : '';
    const rest = picked.filter((p) => p !== 'tech').join(' ');
    return `Show ${cat}events${rest ? ` ${rest}` : ''}`;
  }
  return picked.length ? `${t} (${picked.join(', ')})` : t;
}

function grow(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  sendBtn.disabled = state.busy || (!input.value.trim() && !quick.querySelector('[aria-pressed="true"]'));
}

export function submit(): void {
  if (state.busy) return;
  const prompt = compose(input.value);
  if (!prompt) return;
  input.value = '';
  quick.querySelectorAll('[aria-pressed="true"]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  closeMenu();
  grow();
  void send(prompt);
}

/** Puts text in the composer (palette "use tool", rail actions) and focuses it. */
export function fill(text: string): void {
  input.value = text;
  grow();
  input.focus();
  input.setSelectionRange(text.length, text.length);
}

// ---- slash menu ----
let menuIndex = 0;
function menuItems(): Command[] {
  const m = /^\/(\S*)$/.exec(input.value);
  if (!m) return [];
  return available().filter((c) => c.name.startsWith(m[1]!.toLowerCase()));
}
function closeMenu(): void {
  menu.hidden = true;
  input.removeAttribute('aria-activedescendant');
}
function renderMenu(): void {
  const items = menuItems();
  if (!items.length) return closeMenu();
  menuIndex = Math.min(menuIndex, items.length - 1);
  menu.textContent = '';
  items.forEach((c, i) => {
    const li = el(
      'li',
      'slash-item',
      el('span', 'slash-icon', icon(c.icon, 16)),
      el('span', 'slash-name', `/${c.name}`, c.args ? el('span', 'slash-args', ` ${c.args}`) : null),
      el('span', 'slash-hint', c.hint),
    );
    li.id = `slash-${c.name}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === menuIndex));
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
      pick(c);
    });
    menu.append(li);
  });
  menu.hidden = false;
  input.setAttribute('aria-activedescendant', `slash-${items[menuIndex]!.name}`);
}
function pick(c: Command): void {
  fill(`/${c.name} `);
  closeMenu();
}

export function setBusy(busy: boolean): void {
  sendBtn.disabled = busy || !input.value.trim();
  input.setAttribute('aria-busy', String(busy));
  quick.querySelectorAll('button').forEach((b) => (b.disabled = busy));
  if (!busy) grow();
}

export function setHint(role: Role): void {
  const can =
    role === 'student'
      ? 'search, details and registration'
      : role === 'organizer'
        ? 'your events, scheduling and analytics'
        : 'everything, campus-wide';
  const hint = $('hint');
  hint.textContent = '';
  hint.append(
    el('span', 'hint-role', `${role[0]!.toUpperCase()}${role.slice(1)}`),
    ` · ${can} · `,
    el('kbd', '', '/'),
    ' commands · ',
    el('kbd', '', '⏎'),
    ' send · ',
    el('kbd', '', '⇧⏎'),
    ' new line · ',
    el('kbd', '', `${MOD} K`),
    ' palette',
  );
}

export function initComposer(): void {
  for (const [add, label, ic] of CHIPS) {
    const b = el('button', 'quick-chip', icon(ic, 14), label);
    b.type = 'button';
    b.dataset.add = add;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
      grow();
    });
    quick.append(b);
  }
  input.addEventListener('input', () => {
    grow();
    menuIndex = 0;
    renderMenu();
  });
  input.addEventListener('blur', () => setTimeout(closeMenu, 100));
  input.addEventListener('keydown', (e) => {
    if (!menu.hidden) {
      const items = menuItems();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        menuIndex = (menuIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        return renderMenu();
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && items[menuIndex]) {
        e.preventDefault();
        return pick(items[menuIndex]!);
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        return closeMenu();
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  sendBtn.addEventListener('click', submit);
  grow();
}
