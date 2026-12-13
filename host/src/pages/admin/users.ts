/**
 * Admin Users and Role requests pages. Users: server-side search, role and status filters, sorting and
 * paging; per-row actions (view, suspend/unsuspend, change role, force logout, resend verification). The
 * server refuses self-suspension, self-demotion and removing the last admin; the UI shows its message.
 * Role requests: the organizer approval queue with an optional note on every decision.
 */
import {
  actionButton,
  attempt,
  badge,
  confirmDialog,
  dataTable,
  debounce,
  el,
  fmtStamp,
  get,
  input,
  post,
  qs,
  select,
  toast,
  type Col,
} from '../kit.js';

interface UserRow {
  id: number;
  name: string;
  email: string;
  role: string;
  status: 'active' | 'suspended';
  email_verified: boolean;
  two_factor: boolean;
  created_at: string | null;
}

async function showUser(u: UserRow): Promise<void> {
  const d = await get<Record<string, unknown>>(`/api/admin/users/${u.id}`);
  const dlg = el('dialog', 'dialog');
  dlg.setAttribute('aria-label', `User ${u.name}`);
  const rows: Array<[string, string]> = [
    ['Name', u.name],
    ['Email', u.email],
    ['Phone', String(d.phone ?? 'none')],
    ['Role', u.role],
    ['Status', u.status],
    ['Email verified', u.email_verified ? 'yes' : 'no'],
    ['Two-factor', u.two_factor ? 'on' : 'off'],
    ['Registrations', String(d.registrations)],
    ['Events organized', String(d.events_organized)],
    ['Signed-in devices', String(d.sessions)],
    ['Joined', u.created_at ? fmtStamp(u.created_at) : 'n/a'],
  ];
  const close = el('button', 'btn', 'Close');
  close.type = 'button';
  close.addEventListener('click', () => dlg.close());
  dlg.append(
    el(
      'div',
      'dialog-body',
      el('h2', '', u.name),
      el('dl', 'facts', ...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)])),
      el('div', 'dialog-actions', close),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

export function usersPage(meId: number): Node {
  const q = input('search', '', { placeholder: 'Search name or email', 'aria-label': 'Search users' });
  const role = select([
    ['', 'All roles'],
    ['student', 'Student'],
    ['organizer', 'Organizer'],
    ['admin', 'Admin'],
  ]);
  const status = select([
    ['', 'Any status'],
    ['active', 'Active'],
    ['suspended', 'Suspended'],
  ]);
  role.setAttribute('aria-label', 'Filter by role');
  status.setAttribute('aria-label', 'Filter by status');
  const cols: Col<UserRow>[] = [
    { label: 'Name', sort: 'name', cell: (u) => el('strong', '', u.name) },
    { label: 'Email', sort: 'email', cell: (u) => u.email },
    { label: 'Role', sort: 'role', cell: (u) => badge(u.role, u.role === 'admin' ? 'accent' : 'neutral') },
    { label: 'Status', sort: 'status', cell: (u) => badge(u.status, u.status === 'active' ? 'ok' : 'bad') },
    { label: '2FA', cell: (u) => (u.two_factor ? 'on' : 'off') },
    {
      label: 'Actions',
      cell: (u) => {
        const box = el('div', 'row-actions');
        const self = u.id === meId;
        box.append(actionButton('View', () => showUser(u), 'btn sm'));
        if (!self) {
          box.append(
            actionButton(
              u.status === 'active' ? 'Suspend' : 'Unsuspend',
              async () => {
                if (u.status === 'active') {
                  const c = await confirmDialog({
                    title: `Suspend ${u.name}?`,
                    text: 'They are signed out everywhere and cannot log in until unsuspended.',
                    confirm: 'Suspend',
                    danger: true,
                  });
                  if (!c.ok) return;
                }
                if (
                  await attempt(
                    () => post(`/api/admin/users/${u.id}/${u.status === 'active' ? 'suspend' : 'unsuspend'}`),
                    u.status === 'active' ? 'User suspended.' : 'User unsuspended.',
                  )
                )
                  void t.reload();
              },
              'btn sm',
            ),
            actionButton(
              'Change role',
              async () => {
                const next =
                  u.role === 'student' ? 'organizer' : u.role === 'organizer' ? 'admin' : 'student';
                const c = await confirmDialog({
                  title: `Change role to ${next}?`,
                  text: `${u.name} is currently ${u.role}.`,
                  confirm: `Make ${next}`,
                });
                if (
                  c.ok &&
                  (await attempt(
                    () => post(`/api/admin/users/${u.id}/role`, { role: next }),
                    `Role changed to ${next}.`,
                  ))
                )
                  void t.reload();
              },
              'btn sm',
            ),
            actionButton(
              'Force logout',
              async () =>
                void (await attempt(
                  () => post(`/api/admin/users/${u.id}/force-logout`),
                  'All sessions revoked.',
                )),
              'btn sm',
            ),
          );
          if (!u.email_verified)
            box.append(
              actionButton(
                'Resend verification',
                async () =>
                  void (await attempt(
                    () => post(`/api/admin/users/${u.id}/resend-verification`),
                    'Verification email sent.',
                  )),
                'btn sm',
              ),
            );
        }
        return box;
      },
    },
  ];
  const t = dataTable<UserRow>({
    caption: 'Users',
    cols,
    sort: { key: 'id', dir: 'desc' },
    load: ({ page, pageSize, sort, dir }) =>
      get(
        `/api/admin/users${qs({ q: q.value.trim(), role: role.value, status: status.value, page, page_size: pageSize, sort, dir })}`,
      ),
    empty: { title: 'No users match', hint: 'Clear the filters to see everyone.' },
  });
  const refilter = () => void t.goFirst();
  q.addEventListener('input', debounce(refilter));
  role.addEventListener('change', refilter);
  status.addEventListener('change', refilter);
  return el('div', 'stack', el('div', 'toolbar', q, role, status), t.el);
}

interface Req {
  id: number;
  user_id: number;
  user_name: string;
  user_email: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  note: string | null;
  decided_at: string | null;
  created_at: string;
}
export function requestsPage(): Node {
  const status = select(
    [
      ['', 'All'],
      ['pending', 'Pending'],
      ['approved', 'Approved'],
      ['rejected', 'Rejected'],
    ],
    'pending',
  );
  status.setAttribute('aria-label', 'Filter by status');
  const decide = async (r: Req, approve: boolean) => {
    const c = await confirmDialog({
      title: `${approve ? 'Approve' : 'Reject'} ${r.user_name}?`,
      text: approve
        ? 'They become an organizer and are notified by email and in the app.'
        : 'They are told the request was not approved.',
      confirm: approve ? 'Approve' : 'Reject',
      danger: !approve,
      note: { label: 'Note to the student (optional)' },
    });
    if (
      c.ok &&
      (await attempt(
        () =>
          post(`/api/admin/role-requests/${r.id}/decision`, {
            decision: approve ? 'approve' : 'reject',
            note: c.note,
          }),
        approve ? 'Approved.' : 'Rejected.',
      ))
    )
      void t.reload();
  };
  const t = dataTable<Req>({
    caption: 'Organizer access requests',
    cols: [
      {
        label: 'Student',
        cell: (r) => el('div', '', el('strong', '', r.user_name), el('small', 'muted', r.user_email)),
      },
      { label: 'Reason', cell: (r) => r.reason },
      { label: 'Requested', cell: (r) => fmtStamp(r.created_at) },
      {
        label: 'Status',
        cell: (r) =>
          badge(r.status, r.status === 'pending' ? 'warn' : r.status === 'approved' ? 'ok' : 'bad'),
      },
      { label: 'Note', cell: (r) => r.note ?? '' },
      {
        label: 'Decision',
        cell: (r) =>
          r.status === 'pending'
            ? el(
                'div',
                'row-actions',
                actionButton('Approve', () => decide(r, true), 'btn sm primary'),
                actionButton('Reject', () => decide(r, false), 'btn sm'),
              )
            : '',
      },
    ],
    load: ({ page, pageSize }) =>
      get(`/api/admin/role-requests${qs({ status: status.value, page, page_size: pageSize })}`),
    empty: { title: 'No requests here', hint: 'Students ask for organizer access from their profile.' },
  });
  status.addEventListener('change', () => void t.goFirst());
  void toast;
  return el('div', 'stack', el('div', 'toolbar', status), t.el);
}
