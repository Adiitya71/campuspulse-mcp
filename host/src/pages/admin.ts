/**
 * Entry point of the admin console (/admin/*). Before drawing anything it calls GET /api/admin/ping: the
 * server answers 403 (and writes "admin_access_denied" to the audit log) for anyone who is not an admin with
 * two-factor, and then this page shows a 403 screen with the request id. The layout is different from the
 * portal: ADMIN badge, its own accent colour and a section menu on the left.
 */
import '../bridge/zodJitless.js';
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/pages.css';
import '../styles/design.css';
import { dashboardPage } from './admin/dashboard.js';
import { eventsPage, registrationsPage, venuesPage } from './admin/content.js';
import { auditPage, healthPage, settingsPage } from './admin/system.js';
import { requestsPage, usersPage } from './admin/users.js';
import { attendeesPage, editLoader, eventFormPage } from './portal/organizer.js';
import { ApiError, el, get, pageStatus, startSession } from './kit.js';
import { forbiddenPage, mountShell, type NavItem, type Route } from './shell.js';

const root = document.getElementById('root')!;
const nav: NavItem[] = [
  { href: '/admin', label: 'Dashboard', icon: 'dashboard' },
  { href: '/admin/users', label: 'Users', icon: 'users' },
  { href: '/admin/requests', label: 'Role requests', icon: 'shield' },
  { href: '/admin/events', label: 'Events', icon: 'calendar' },
  { href: '/admin/registrations', label: 'Registrations', icon: 'ticket' },
  { href: '/admin/venues', label: 'Venues', icon: 'building' },
  { href: '/admin/audit', label: 'Audit log', icon: 'scroll' },
  { href: '/admin/health', label: 'System health', icon: 'heart' },
  { href: '/admin/settings', label: 'Settings', icon: 'settings' },
  { href: '/app', label: 'Back to portal', icon: 'chevron-left', external: true },
];

async function main() {
  const me = await startSession();
  if (!me) return;
  try {
    await get('/api/admin/ping'); // the server decides; this call also records a denied attempt
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return forbiddenPage(root, e.message, e.requestId, '/app');
    throw e;
  }
  const routes: Route[] = [
    { path: '/admin', title: 'Dashboard', render: () => dashboardPage() },
    { path: '/admin/users', title: 'Users', render: (c) => usersPage(c.me.user.id) },
    { path: '/admin/requests', title: 'Role requests', render: () => requestsPage() },
    { path: '/admin/events', title: 'Events', render: () => eventsPage() },
    {
      path: '/admin/events/:id/edit',
      title: 'Edit event',
      crumbs: ['Events'],
      render: async (c) => eventFormPage(await editLoader(c.params.id!), '/admin/events'),
    },
    {
      path: '/admin/events/:id/attendees',
      title: 'Attendees',
      crumbs: ['Events'],
      render: (c) => attendeesPage(c.params.id!, c.setTitle),
    },
    { path: '/admin/registrations', title: 'Registrations', render: () => registrationsPage() },
    { path: '/admin/venues', title: 'Venues', render: () => venuesPage() },
    { path: '/admin/audit', title: 'Audit log', render: () => auditPage() },
    { path: '/admin/health', title: 'System health', render: () => healthPage() },
    { path: '/admin/settings', title: 'Settings', render: () => settingsPage() },
  ];
  mountShell({ kind: 'admin', brand: 'CampusPulse', me, nav, routes, home: '/admin', root });
}
main().catch((e: unknown) => {
  root.replaceChildren(
    pageStatus(
      'error',
      'The admin console could not start',
      e instanceof Error ? e.message : String(e),
      Object.assign(el('a', 'btn', 'Reload'), { href: location.href }),
    ),
  );
});
