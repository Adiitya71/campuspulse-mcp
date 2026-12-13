/**
 * Page shell and router shared by the two layouts. "portal" is the friendly layout for students and
 * organizers; "admin" is a denser console layout with an ADMIN badge and its own accent colour (same design
 * tokens, different `theme-admin` override). Routing is client-side (pushState): links marked data-link
 * swap the main area without reloading, so the in-memory access token survives navigation. Every page gets
 * a title, breadcrumbs, a focused heading for screen readers, and a loading or error state.
 */
import { onLive } from './live.js';
import type { IconName } from '../bridge/icons.js';
import { initTheme, setThemePref } from '../bridge/theme.js';
import { logout } from '../bridge/session.js';
import {
  ApiError,
  badge,
  button,
  el,
  errorState,
  hydrateIcons,
  icon,
  pageStatus,
  skeleton,
  type Me,
} from './kit.js';

export interface PageCtx {
  me: Me;
  params: Record<string, string>;
  /** Replace the page title/breadcrumb text (for pages that learn their name after loading). */
  setTitle(title: string): void;
  /** Update the unread-notification badge. */
  setUnread(n: number): void;
}
export interface Route {
  path: string;
  title: string;
  crumbs?: string[];
  roles?: Array<Me['user']['role']>;
  render(ctx: PageCtx): Promise<Node> | Node;
}
export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  roles?: Array<Me['user']['role']>;
  /** Plain link (full page load), e.g. the chat page which is a separate app. */
  external?: boolean;
  badge?: 'unread';
}

const compile = (path: string) => {
  const names: string[] = [];
  const re = new RegExp(
    '^' + path.replace(/:([a-z_]+)/g, (_m, n: string) => (names.push(n), '([^/]+)')) + '/?$',
  );
  return { re, names };
};

export function mountShell(o: {
  kind: 'portal' | 'admin';
  brand: string;
  me: Me;
  nav: NavItem[];
  routes: Route[];
  home: string;
  root: HTMLElement;
}): void {
  initTheme();
  const { me } = o;
  const admin = o.kind === 'admin';
  const visible = (roles?: Array<Me['user']['role']>) => !roles || roles.includes(me.user.role);

  const side = el('aside', 'side');
  const navEl = el('nav', 'side-nav');
  navEl.setAttribute('aria-label', admin ? 'Admin sections' : 'Portal sections');
  const unreadBadge = el('span', 'nav-badge');
  const links = new Map<string, HTMLAnchorElement>();
  for (const n of o.nav.filter((x) => visible(x.roles))) {
    const a = el('a', 'side-link', icon(n.icon, 18), el('span', 'side-label', n.label));
    a.href = n.href;
    if (!n.external) a.dataset.link = '';
    if (n.badge === 'unread') a.append(unreadBadge);
    navEl.append(a);
    links.set(n.href, a);
  }
  const logo = el(
    'a',
    'side-brand',
    el('span', 'pg-logo', icon('activity', 18)),
    el('span', 'brand-name', o.brand),
  );
  logo.href = o.home;
  logo.dataset.link = '';
  side.append(logo, navEl);

  const crumbs = el('nav', 'crumbs');
  crumbs.setAttribute('aria-label', 'Breadcrumb');
  const themeBtn = button('pg-icon-btn', 'Switch theme', icon('sun', 18));
  const syncTheme = () => {
    const dark = document.documentElement.dataset.scheme === 'dark';
    themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon', 18));
    themeBtn.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  };
  themeBtn.addEventListener('click', () => {
    const dark = document.documentElement.dataset.scheme === 'dark';
    setThemePref(dark ? 'light' : 'dark');
    setTimeout(syncTheme, 50);
  });
  const roleBadge = badge(admin ? 'ADMIN' : me.user.role, admin ? 'accent' : 'neutral');
  roleBadge.classList.add('pg-role');
  roleBadge.title = `Signed in as ${me.user.name} (${me.user.role})`;
  const out = button('btn ghost sm', '', icon('logout', 14), 'Log out');
  out.addEventListener('click', () => void logout());
  const who = el('span', 'who', me.user.name);
  const top = el('header', 'top', crumbs, el('span', 'spacer'), who, roleBadge, themeBtn, out);

  const banner = el('div', 'banner');
  banner.setAttribute('role', 'status');
  if (me.settings.maintenance_banner) banner.append(icon('warning', 16), me.settings.maintenance_banner);
  else banner.hidden = true;

  const main = el('main', 'pg-main');
  main.id = 'main';
  main.tabIndex = -1;
  const col = el('div', 'pg-col', top, banner, main);
  const skip = el('a', 'skip-link', 'Skip to content');
  skip.href = '#main';
  const toasts = el('div', 'toasts');
  toasts.id = 'toasts';
  toasts.setAttribute('aria-live', 'polite');
  const shell = el('div', `pg pg-${o.kind}${admin ? ' theme-admin' : ''}`, skip, side, col, toasts);
  document.body.classList.add('pg-body');
  o.root.replaceChildren(shell);
  hydrateIcons(shell);
  syncTheme();

  const setUnread = (n: number) => {
    unreadBadge.textContent = n > 0 ? String(n > 99 ? '99+' : n) : '';
    unreadBadge.hidden = n <= 0;
    unreadBadge.setAttribute('aria-label', `${n} unread`);
  };
  setUnread(me.unread);
  // The live stream keeps the bell badge current (only the portal opens it).
  onLive((e) => {
    if (e.type === 'notification' || e.type === 'hello') setUnread(e.unread);
  });

  const routes = o.routes.map((r) => ({ r, ...compile(r.path) }));
  let seq = 0;
  async function show(pathname: string, push: boolean): Promise<void> {
    const mine = ++seq;
    const hit = routes.map((x) => ({ x, m: x.re.exec(pathname) })).find((h) => h.m);
    const route = hit?.x.r;
    if (push) history.pushState({}, '', pathname);
    for (const [href, a] of links) {
      const on = pathname === href || (href !== o.home && pathname.startsWith(href + '/'));
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    const params: Record<string, string> = {};
    hit?.x.names.forEach((n, i) => (params[n] = decodeURIComponent(hit.m![i + 1]!)));
    let title = route?.title ?? 'Page not found';
    const heading = el('h1', 'page-title', title);
    const paint = (t: string) => {
      title = t;
      heading.textContent = t;
      document.title = `${t} · CampusPulse ${admin ? 'Admin' : ''}`.replace(/ $/, '');
      crumbs.replaceChildren(
        ...[o.brand, ...(route?.crumbs ?? []), t].flatMap((c, i, all): Node[] => [
          ...(i ? [icon('chevron-right', 12)] : []),
          el('span', i === all.length - 1 ? 'crumb-current' : '', c),
        ]),
      );
      const last = crumbs.lastElementChild;
      if (last) last.setAttribute('aria-current', 'page');
    };
    paint(title);
    const body = el('div', 'page-body');
    main.replaceChildren(heading, body);
    if (!route)
      return void body.append(
        pageStatus('empty', 'This page does not exist', 'Check the address or use the menu.'),
      );
    if (!visible(route.roles)) {
      body.append(
        pageStatus(
          'error',
          'Not available for your role',
          `This page is for ${route.roles?.join(' or ')} accounts.`,
        ),
      );
      return;
    }
    body.append(skeleton());
    try {
      const node = await route.render({ me, params, setTitle: paint, setUnread });
      if (mine !== seq) return; // a newer navigation won
      body.replaceChildren(node);
      hydrateIcons(body);
    } catch (e) {
      if (mine !== seq) return;
      if (e instanceof ApiError && e.status === 401) return void location.replace('/login');
      body.replaceChildren(errorState(e, () => void show(location.pathname, false)));
    }
    main.scrollTop = 0;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  document.addEventListener('click', (ev) => {
    const a = (ev.target as Element).closest<HTMLAnchorElement>('a[data-link]');
    if (!a || ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    void show(new URL(a.href).pathname, true);
  });
  window.addEventListener('popstate', () => void show(location.pathname, false));
  const prefix = admin ? '/admin' : '/app';
  const inside = location.pathname === prefix || location.pathname.startsWith(prefix + '/');
  void show(inside ? location.pathname : o.home, false);
}

/** Full-page 403 (used before the admin shell is built). Shows the server's request id for support. */
export function forbiddenPage(root: HTMLElement, message: string, requestId: string, home: string): void {
  initTheme();
  const back = el('a', 'btn primary', 'Go to your dashboard');
  back.href = home;
  const box = el(
    'main',
    'forbidden',
    icon('shield', 40),
    el('h1', '', '403 · Access denied'),
    el('p', '', message),
    requestId ? el('small', 'req-id', `Request id: ${requestId}`) : null,
    back,
  );
  document.title = '403 · Access denied · CampusPulse';
  document.body.classList.add('pg-body');
  root.replaceChildren(box);
  hydrateIcons(box);
}
