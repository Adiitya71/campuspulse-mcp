/**
 * Entry point of the user portal (/app/*): students and organizers. Signs in from the refresh cookie (or
 * sends the visitor to the login page), then mounts the portal layout with its routes. The left rail shows
 * Chat, Browse events, My events, Tickets, Notifications and Profile; organizers also get Hosted events,
 * Create event and Analytics. Chat is a separate page (the original MCP host UI) opened from the rail.
 */
import '../bridge/zodJitless.js';
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/pages.css';
import '../styles/design.css';
import { ApiError, el, pageStatus, startSession } from './kit.js';
import { attendeesPage, analyticsPage, editLoader, eventFormPage, hostedPage } from './portal/organizer.js';
import { browsePage, myEventsPage } from './portal/events.js';
import { checkinPage } from './portal/checkin.js';
import { settingsPage } from './portal/settings.js';
import { ticketsPage } from './portal/tickets.js';
import { startLive } from './live.js';
import { notificationsPage } from './portal/notifications.js';
import { mountShell, type NavItem, type Route } from './shell.js';

const root = document.getElementById('root')!;

const nav: NavItem[] = [
  { href: '/app/chat', label: 'Chat', icon: 'message', external: true },
  { href: '/app/browse', label: 'Browse events', icon: 'search' },
  { href: '/app/my-events', label: 'My events', icon: 'calendar-check' },
  { href: '/app/tickets', label: 'Tickets', icon: 'ticket' },
  { href: '/app/notifications', label: 'Notifications', icon: 'bell', badge: 'unread' },
  { href: '/app/settings', label: 'Settings', icon: 'settings' },
  { href: '/app/organizer/events', label: 'Hosted events', icon: 'clipboard', roles: ['organizer', 'admin'] },
  {
    href: '/app/organizer/create',
    label: 'Create event',
    icon: 'calendar-plus',
    roles: ['organizer', 'admin'],
  },
  { href: '/app/organizer/analytics', label: 'Analytics', icon: 'chart', roles: ['organizer', 'admin'] },
  { href: '/profile', label: 'Profile and security', icon: 'user', external: true },
];
const org = ['organizer', 'admin'] as const;
const routes = (): Route[] => [
  { path: '/app', title: 'Browse events', render: () => browsePage() },
  { path: '/app/browse', title: 'Browse events', render: () => browsePage() },
  { path: '/app/my-events', title: 'My events', render: () => myEventsPage() },
  { path: '/app/tickets', title: 'Tickets', render: () => ticketsPage() },
  { path: '/app/notifications', title: 'Notifications', render: (c) => notificationsPage(c.setUnread) },
  { path: '/app/settings', title: 'Settings', render: () => settingsPage() },
  {
    path: '/app/organizer/events',
    title: 'Hosted events',
    crumbs: ['Organizer'],
    roles: [...org],
    render: () => hostedPage(),
  },
  {
    path: '/app/organizer/create',
    title: 'Create event',
    crumbs: ['Organizer'],
    roles: [...org],
    render: () => eventFormPage(),
  },
  {
    path: '/app/organizer/events/:id/edit',
    title: 'Edit event',
    crumbs: ['Organizer', 'Hosted events'],
    roles: [...org],
    render: async (c) => eventFormPage(await editLoader(c.params.id!)),
  },
  {
    path: '/app/organizer/events/:id/attendees',
    title: 'Attendees',
    crumbs: ['Organizer', 'Hosted events'],
    roles: [...org],
    render: (c) => attendeesPage(c.params.id!, c.setTitle),
  },
  {
    path: '/app/organizer/events/:id/check-in',
    title: 'Check-in',
    crumbs: ['Organizer', 'Hosted events'],
    roles: [...org],
    render: (c) => checkinPage(c.params.id!, c.setTitle),
  },
  {
    path: '/app/organizer/analytics',
    title: 'Analytics',
    crumbs: ['Organizer'],
    roles: [...org],
    render: () => analyticsPage(),
  },
];

async function main() {
  const me = await startSession();
  if (!me) return;
  mountShell({ kind: 'portal', brand: 'CampusPulse', me, nav, routes: routes(), home: '/app/browse', root });
  startLive();
}
main().catch((e: unknown) => {
  root.replaceChildren(
    pageStatus(
      'error',
      'CampusPulse could not start',
      e instanceof ApiError || e instanceof Error ? e.message : String(e),
      Object.assign(el('a', 'btn', 'Reload'), { href: location.href }),
    ),
  );
});
