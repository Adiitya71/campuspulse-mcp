/**
 * /dev/styleguide: every component of the design system in the light and the dark theme, side by side, so a
 * change can be checked in one place. Static, no data, no login; it is a development aid and says so (noindex).
 * Components are the same CSS classes the real pages use (design.css), so what is shown here is what ships.
 */
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/pages.css';
import '../styles/design.css';
import { effectiveTheme, initTheme, setThemePref } from '../bridge/theme.js';
import { mountSky } from './sky.js';

type K = Record<string, string>;
function e<T extends keyof HTMLElementTagNameMap>(tag: T, attrs: K = {}, ...kids: Array<Node | string>) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
const section = (title: string, ...kids: Node[]) => e('section', {}, e('h2', {}, title), ...kids);
const row = (...kids: Node[]) => e('div', { class: 'row' }, ...kids);

function swatches(): Node {
  const s = (cls: string, name: string) => e('div', { class: `swatch ${cls}` }, name);
  return e(
    'div',
    { class: 'swatches' },
    s('sw-accent', 'accent'),
    s('sw-amber', 'amber'),
    s('sw-clear', 'weather: clear'),
    s('sw-cloud', 'weather: cloud'),
    s('sw-rain', 'weather: rain'),
    s('sw-surface', 'surface'),
  );
}

function components(): HTMLElement {
  const wrap = e('div', { class: 'sg' });
  wrap.append(
    e('h1', {}, 'Style guide'),
    section('Color', swatches()),
    section(
      'Type',
      e('p', { class: 'eyebrow' }, 'Label · uppercase'),
      e('h1', {}, 'Display heading'),
      e('p', {}, 'Body text in Inter. Numbers line up: 1,234 · 567 · 89.'),
    ),
    section(
      'Button',
      row(
        e('button', { class: 'btn primary' }, 'Primary'),
        e('button', { class: 'btn secondary' }, 'Secondary'),
        e('button', { class: 'btn' }, 'Default'),
        e('button', { class: 'btn ghost' }, 'Ghost'),
        e('button', { class: 'btn danger' }, 'Danger'),
        e('button', { class: 'btn primary', 'aria-busy': 'true' }, 'Sending'),
      ),
    ),
    section(
      'Input, Select, Checkbox',
      row(
        e('input', { class: 'input', placeholder: 'Search events', 'aria-label': 'Search events' }),
        e('input', {
          class: 'input',
          value: 'Invalid value',
          'aria-invalid': 'true',
          'aria-label': 'Invalid example',
        }),
        (() => {
          const s = e('select', { class: 'input', 'aria-label': 'Category' });
          s.append(e('option', {}, 'All categories'), e('option', {}, 'Tech'));
          return s;
        })(),
        e('label', {}, e('input', { type: 'checkbox', checked: '' }), ' Remember me'),
      ),
    ),
    section(
      'Badge and Chip',
      row(
        e('span', { class: 'badge ok' }, 'Registered'),
        e('span', { class: 'badge warn' }, 'Waitlist #2'),
        e('span', { class: 'badge bad' }, 'Cancelled'),
        e('span', { class: 'badge accent' }, 'tech'),
        e('span', { class: 'badge neutral' }, 'Outdoor'),
        e('span', { class: 'weather-chip', 'data-weather': 'clear' }, 'Clear · 10% rain'),
        e('span', { class: 'weather-chip', 'data-weather': 'rain' }, 'Rain · 80%'),
      ),
      row(
        e('button', { class: 'chip', 'aria-pressed': 'true' }, 'All'),
        e('button', { class: 'chip', 'aria-pressed': 'false' }, 'Sports'),
        e('button', { class: 'chip', 'aria-pressed': 'false' }, 'Workshop'),
      ),
    ),
    section(
      'Tabs',
      e(
        'div',
        { class: 'tabs', role: 'tablist' },
        e('button', { class: 'tab', role: 'tab', 'aria-selected': 'true' }, 'Upcoming'),
        e('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, 'Past'),
        e('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, 'Waitlist'),
      ),
    ),
    section(
      'Card (event)',
      e(
        'div',
        { class: 'event-grid' },
        (() => {
          const c = e(
            'article',
            { class: 'event-card', 'data-weather': 'rain', 'data-category': 'tech' },
            row(
              e('span', { class: 'badge accent' }, 'tech'),
              e('span', { class: 'weather-chip', 'data-weather': 'rain' }, 'Rain · 70%'),
            ),
            e('h3', {}, 'Web Security 101'),
            e('p', { class: 'event-meta' }, 'Fri 18 Dec · 16:00 · Main Auditorium'),
            e('div', { class: 'seat-bar' }, e('span', {})),
            e('p', { class: 'event-meta' }, '12 of 120 seats left'),
            e('div', { class: 'card-actions' }, e('button', { class: 'btn sm primary' }, 'Register')),
          );
          c.querySelector<HTMLElement>('.seat-bar')!.style.setProperty('--fill', '90');
          c.querySelector<HTMLElement>('.seat-bar')!.dataset.level = 'high';
          return c;
        })(),
      ),
    ),
    section(
      'Table',
      e(
        'table',
        { class: 'table' },
        e('thead', {}, e('tr', {}, e('th', {}, 'Name'), e('th', {}, 'Role'), e('th', {}, 'Status'))),
        e(
          'tbody',
          {},
          e(
            'tr',
            {},
            e('td', {}, 'Aarav Shah'),
            e('td', {}, 'student'),
            e('td', {}, e('span', { class: 'badge ok' }, 'active')),
          ),
          e(
            'tr',
            {},
            e('td', {}, 'Rohan Deshmukh'),
            e('td', {}, 'organizer'),
            e('td', {}, e('span', { class: 'badge warn' }, 'pending')),
          ),
        ),
      ),
    ),
    section(
      'Skeleton, Avatar',
      row(
        e('span', { class: 'skeleton' }),
        e('span', { class: 'avatar' }, 'AS'),
        e('span', { class: 'avatar', 'data-role': 'organizer' }, 'RD'),
      ),
      e('div', { class: 'skeleton', 'aria-hidden': 'true' }, ' '),
    ),
    section(
      'Empty state',
      e(
        'div',
        { class: 'empty card' },
        e('strong', {}, 'No events match'),
        e('span', {}, 'Try another category or date.'),
      ),
    ),
    section(
      'Modal and Toast',
      e(
        'div',
        { class: 'dialog', role: 'dialog', 'aria-label': 'Example dialog' },
        e('h3', {}, 'Cancel registration?'),
        e('p', {}, 'This frees your seat.'),
        row(
          e('button', { class: 'btn danger' }, 'Cancel registration'),
          e('button', { class: 'btn ghost' }, 'Keep'),
        ),
      ),
      e('div', { class: 'toast', role: 'status' }, 'Registered for Web Security 101.'),
    ),
  );
  return wrap;
}

const root = document.getElementById('root')!;
root.replaceChildren();
initTheme();
const hero = e('header', { class: 'sky' }, e('h1', { class: 'sg-title' }, 'CampusPulse style guide'));
mountSky(hero);
// Theme switch: the same components, re-themed (light-dark() tokens resolve at the page root, so it is one page, two modes).
const toggle = e('button', { class: 'btn sg-toggle', type: 'button' }, '');
const label = () =>
  (toggle.textContent = effectiveTheme() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
toggle.addEventListener('click', () => {
  setThemePref(effectiveTheme() === 'dark' ? 'light' : 'dark');
  label();
});
label();
hero.append(toggle);
root.append(hero, components());
document.title = 'CampusPulse style guide';
