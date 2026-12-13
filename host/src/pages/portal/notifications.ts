/** Notifications page: newest first, unread highlighted, mark one or all as read. Reads only the caller's own rows. */
import {
  actionButton,
  ago,
  el,
  errorState,
  get,
  hydrateIcons,
  icon,
  pageStatus,
  post,
  skeleton,
  type Me,
} from '../kit.js';

interface Note {
  id: number;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export function notificationsPage(setUnread: (n: number) => void): Node {
  const host = el('div', 'stack');
  let onlyUnread = false;
  async function load(): Promise<void> {
    host.replaceChildren(skeleton(4));
    try {
      const r = await get<{ rows: Note[]; unread: number }>(
        `/api/me/notifications?page_size=50${onlyUnread ? '&unread=1' : ''}`,
      );
      setUnread(r.unread);
      const all = actionButton(
        'Mark all as read',
        async () => (await post('/api/me/notifications/read-all'), void load()),
        'btn sm',
        'check',
      );
      all.disabled = r.unread === 0;
      const filter = el('label', 'check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = onlyUnread;
      box.addEventListener('change', () => ((onlyUnread = box.checked), void load()));
      filter.append(box, ' Unread only');
      const bar = el('div', 'toolbar', filter, el('span', 'spacer'), all);
      if (!r.rows.length)
        return void host.replaceChildren(
          bar,
          pageStatus('empty', 'No notifications', 'Updates about your events and requests show up here.'),
        );
      const ul = el('ul', 'notes');
      for (const n of r.rows) {
        const li = el('li', `note${n.read_at ? '' : ' unread'}`);
        const text = el(
          'div',
          'note-text',
          el('strong', '', n.title),
          n.body ? el('p', '', n.body) : null,
          el('small', '', ago(n.created_at)),
        );
        li.append(
          icon(n.kind.startsWith('role') ? 'shield' : n.kind.includes('cancel') ? 'circle-x' : 'bell', 18),
          text,
        );
        if (!n.read_at)
          li.append(
            actionButton(
              'Mark read',
              async () => (await post(`/api/me/notifications/${n.id}/read`), void load()),
              'btn ghost sm',
            ),
          );
        ul.append(li);
      }
      host.replaceChildren(bar, ul);
      hydrateIcons(host);
    } catch (e) {
      host.replaceChildren(errorState(e, () => void load()));
    }
  }
  void load();
  void ({} as Me);
  return host;
}
