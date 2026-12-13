/**
 * Settings page: how I am notified (bell / email / SMS, quiet hours), my calendar (download everything, or a
 * private subscribe link), and my data (export as JSON, delete my account). Deleting needs the password again.
 * The calendar link is shown once when it is created, because the server keeps only a hash of it.
 */
import {
  actionButton,
  apiOrigin,
  attempt,
  button,
  call,
  del,
  download,
  el,
  errorState,
  field,
  get,
  input,
  post,
  put,
  skeleton,
  toast,
} from '../kit.js';

interface Prefs {
  in_app: boolean;
  email: boolean;
  sms: boolean;
  quiet_start: string | null;
  quiet_end: string | null;
}

function check(label: string, checked: boolean): [HTMLElement, HTMLInputElement] {
  const box = input('checkbox');
  box.checked = checked;
  return [el('label', 'check', box, ` ${label}`), box];
}

function prefsCard(p: Prefs): HTMLElement {
  const [inApp, inAppBox] = check('In the app (bell)', p.in_app);
  const [mail, mailBox] = check('Email', p.email);
  const [sms, smsBox] = check('SMS (needs a verified phone number)', p.sms);
  const qs = input('time', p.quiet_start ?? '', { 'aria-label': 'Quiet hours start' });
  const qe = input('time', p.quiet_end ?? '', { 'aria-label': 'Quiet hours end' });
  const save = actionButton(
    'Save',
    async () => {
      const body = {
        in_app: inAppBox.checked,
        email: mailBox.checked,
        sms: smsBox.checked,
        quiet_start: qs.value || null,
        quiet_end: qe.value || null,
      };
      await attempt(() => put('/api/me/notification-prefs', body), 'Preferences saved.');
    },
    'btn primary',
  );
  return el(
    'section',
    'panel',
    el('h2', '', 'Notifications'),
    el('p', 'muted', 'Choose how you hear about waitlist seats, cancellations, changes and weather alerts.'),
    inApp,
    mail,
    sms,
    el(
      'div',
      'row',
      field('qs', 'Quiet hours from', qs),
      field('qe', 'until', qe, 'Email and SMS wait until quiet hours end. The bell is never delayed.'),
    ),
    save,
  );
}

function calendarCard(): HTMLElement {
  const out = el('div', 'stack');
  const make = actionButton(
    'Create private subscribe link',
    async () => {
      const r = await post<{ token: string; path: string }>('/api/me/calendar-feed');
      const url = `${apiOrigin() || location.origin}${r.path}`;
      const box = input('text', url, { readonly: 'true', 'aria-label': 'Calendar subscribe link' });
      const copy = button('btn sm', '', 'Copy');
      copy.addEventListener(
        'click',
        () => void navigator.clipboard?.writeText(url).then(() => toast('Copied.', 'success')),
      );
      out.replaceChildren(
        el(
          'p',
          'muted',
          'Copy this link into Google Calendar, Apple Calendar or Outlook (“subscribe from URL”). It is shown only now. Anyone with the link can see your events, so keep it private; creating a new one stops the old one.',
        ),
        el('div', 'row', box, copy),
      );
    },
    'btn',
    'calendar',
  );
  const stop = actionButton('Stop sharing', async () => {
    await attempt(() => del('/api/me/calendar-feed'), 'Subscribe link turned off.');
    out.replaceChildren();
  });
  return el(
    'section',
    'panel',
    el('h2', '', 'Calendar'),
    el(
      'div',
      'row',
      actionButton(
        'Download all my events (.ics)',
        () => download('/api/me/calendar.ics', 'campuspulse.ics'),
        'btn',
        'calendar',
      ),
      make,
      stop,
    ),
    out,
  );
}

function privacyCard(): HTMLElement {
  const pw = input('password', '', { autocomplete: 'current-password', 'aria-label': 'Password' });
  const typed = input('text', '', { placeholder: 'DELETE', 'aria-label': 'Type DELETE to confirm' });
  const go = button('btn danger', '', 'Delete my account');
  go.addEventListener('click', () => {
    go.disabled = true;
    void (async () => {
      try {
        await call('DELETE', '/api/me', { password: pw.value, confirm: typed.value });
        toast('Your account was deleted. Signing out…', 'success');
        setTimeout(() => location.replace('/'), 1500);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error', 6000);
        go.disabled = false;
      }
    })();
  });
  return el(
    'section',
    'panel',
    el('h2', '', 'My data'),
    el('p', 'muted', 'Download everything CampusPulse holds about you as a JSON file.'),
    actionButton(
      'Export my data',
      () => download('/api/me/export', 'my-campuspulse-data.json'),
      'btn',
      'download',
    ),
    el('h3', '', 'Delete my account'),
    el(
      'p',
      'muted',
      'Your registrations are cancelled, you are signed out everywhere and you cannot log in again. Your personal details are erased after 30 days.',
    ),
    field('pw', 'Your password', pw),
    field('conf', 'Type DELETE to confirm', typed),
    go,
  );
}

export function settingsPage(): Node {
  const host = el('div', 'stack');
  host.append(skeleton(3));
  get<Prefs>('/api/me/notification-prefs')
    .then((p) => host.replaceChildren(prefsCard(p), calendarCard(), privacyCard()))
    .catch((e: unknown) => host.replaceChildren(errorState(e)));
  return host;
}
