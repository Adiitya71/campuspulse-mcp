/**
 * Account pages for the host: sign up, log in (with the second step), verify email, verify phone,
 * forgot and reset password, profile and security (password, two-factor, signed-in devices). One small
 * page routed by location.pathname. It talks to the account API on the MCP server (/auth/*) with
 * fetch; the access token is kept in memory only (see ../bridge/token.ts), the refresh token is an
 * httpOnly cookie this code can never read. All text is written with textContent (no innerHTML).
 */
import '../bridge/zodJitless.js'; // keep the same CSP-safe zod setup as the main bundle
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/design.css';
import { mountSky } from '../pages/sky.js';
import { MIN_PASSWORD_LENGTH, passwordScore } from '../../../server/src/accounts/strength.js';
import { apiBase, silentRefresh } from '../bridge/session.js';
import { getToken, setToken } from '../bridge/token.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Reply {
  ok: boolean;
  status: number;
  data: Json;
}

const root = document.getElementById('root')!;
let AUTH = '';
let demoMode = false;
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- tiny DOM helpers
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean> = {},
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false) continue;
    e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c) e.append(c);
  return e;
}

async function api(path: string, method = 'GET', body?: unknown, bearer?: string): Promise<Reply> {
  const token = bearer ?? getToken();
  try {
    const res = await fetch(AUTH + path, {
      method,
      credentials: 'include',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as Json };
  } catch {
    return { ok: false, status: 0, data: { message: 'Cannot reach the server. Is it running?' } };
  }
}

// ---------------------------------------------------------------- form building blocks
function field(id: string, label: string, opts: Record<string, string | boolean> = {}, hint?: string) {
  // A six-digit numeric code is drawn as six cells (one real input, so paste and autofill just work).
  const isOtp = opts.maxlength === '6' && opts.inputmode === 'numeric';
  const isPassword = opts.type === 'password';
  // A floating label needs an empty-looking placeholder (' '); a real placeholder is shown only while focused.
  const realPlaceholder = typeof opts.placeholder === 'string' ? opts.placeholder : '';
  const input = h('input', {
    id,
    name: id,
    class: isOtp ? 'input otp' : 'input',
    ...opts,
    ...(isOtp ? {} : { placeholder: ' ' }),
  });
  if (realPlaceholder && !isOtp) {
    input.addEventListener('focus', () => (input.placeholder = realPlaceholder));
    input.addEventListener('blur', () => (input.placeholder = ' '));
  }
  const floating = !isOtp;
  const wrap = h('div', {
    class: 'auth-field' + (floating ? ' floating' : '') + (isPassword ? ' has-reveal' : ''),
  });
  const lab = h('label', { for: id }, label);
  const err = h('small', { class: 'field-error', id: id + '-err', 'aria-live': 'polite' });
  // Floating labels sit AFTER the input so CSS (:placeholder-shown) can lift them; plain labels sit before.
  if (floating) wrap.append(input, lab);
  else wrap.append(lab, input);
  if (isPassword) {
    const eye = h('button', {
      type: 'button',
      class: 'reveal',
      'aria-label': 'Show password',
      'aria-pressed': 'false',
    });
    eye.textContent = '';
    eye.append(eyeIcon());
    eye.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      eye.setAttribute('aria-pressed', String(show));
      eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
    wrap.append(eye);
  }
  if (hint) wrap.append(h('small', { class: 'auth-hint', id: id + '-hint' }, hint));
  wrap.append(err);
  if (hint) input.setAttribute('aria-describedby', id + '-hint');
  // Inline validation once the person leaves the field (never while still typing the first time).
  input.addEventListener('blur', () => {
    const bad = input.value !== '' && !input.checkValidity();
    input.setAttribute('aria-invalid', String(bad));
    err.textContent = bad ? input.validationMessage : '';
  });
  input.addEventListener('input', () => {
    if (input.getAttribute('aria-invalid') === 'true' && input.checkValidity()) {
      input.setAttribute('aria-invalid', 'false');
      err.textContent = '';
    }
    if (isOtp) input.value = input.value.replace(/\D/g, '').slice(0, 6); // digits only, also after a paste
  });
  return { wrap, input };
}

/** Eye icon (Lucide "eye" path), built with the DOM so nothing is parsed from a string. */
function eyeIcon(): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [
    'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z',
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  ]) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function strengthMeter(input: HTMLInputElement) {
  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];
  const bar = h('div', { class: 'meter', role: 'img', 'aria-label': 'Password strength' });
  const segs = [0, 1, 2, 3].map(() => h('span'));
  segs.forEach((s) => bar.append(s));
  const text = h(
    'small',
    { class: 'auth-hint', 'aria-live': 'polite' },
    'Use at least ' + MIN_PASSWORD_LENGTH + ' characters.',
  );
  const update = () => {
    const v = input.value;
    const score = v ? passwordScore(v) : 0;
    segs.forEach((s, i) => (s.dataset.on = String(v ? i < Math.max(score, 1) : false)));
    bar.dataset.level = String(score);
    bar.setAttribute('aria-label', `Password strength: ${v ? labels[score] : 'empty'}`);
    text.textContent = !v
      ? `Use at least ${MIN_PASSWORD_LENGTH} characters.`
      : v.length < MIN_PASSWORD_LENGTH
        ? `${labels[score]}: ${MIN_PASSWORD_LENGTH - v.length} more characters needed.`
        : labels[score]!;
  };
  input.addEventListener('input', update);
  update();
  return h('div', { class: 'auth-meter' }, bar, text);
}

function message(box: HTMLElement, text: string, kind: 'error' | 'ok' = 'error') {
  box.textContent = text;
  box.dataset.kind = kind;
  box.hidden = !text;
  if (text && kind === 'ok') box.prepend(checkMark());
}

/** Small animated check for success messages (drawn with the DOM, respects reduced motion via CSS). */
function checkMark(): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '3');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('auth-check');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M5 13l4 4L19 7');
  svg.append(p);
  return svg;
}

function card(title: string, lead: string | null, ...body: Child[]) {
  const brand = h('a', { href: '/', class: 'auth-brand' }, 'CampusPulse');
  const msg = h('p', { class: 'auth-msg', role: 'alert', hidden: true });
  root.replaceChildren(
    h(
      'section',
      { class: 'auth-card' },
      brand,
      h('h1', {}, title),
      lead ? h('p', { class: 'auth-lead' }, lead) : null,
      msg,
      ...body,
    ),
  );
  document.title = `${title} · CampusPulse`;
  return msg;
}

function submitButton(label: string) {
  return h('button', { type: 'submit', class: 'btn primary auth-submit' }, label);
}

/** Wires a form: disables the button while the request runs, shows server errors in the alert box. */
function onSubmit(form: HTMLFormElement, msg: HTMLElement, run: () => Promise<Reply | void>) {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    message(msg, '');
    void run()
      .then((r) => {
        if (r && !r.ok) message(msg, String(r.data.message ?? 'Something went wrong. Try again.'));
      })
      .finally(() => {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      });
  });
}

const link = (href: string, text: string) => h('a', { href, class: 'auth-link' }, text);
const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const go = (path: string) => location.assign(path);
/** Where to go after signing in: a safe ?next= path, else the admin console for admins and the portal for everyone else. */
const home = (role?: string): string => {
  const next = params.get('next') ?? '';
  if (/^\/(app|admin)(\/[A-Za-z0-9/_-]*)?$/.test(next) && (role === 'admin' || !next.startsWith('/admin')))
    return next;
  return role === 'admin' ? '/admin' : '/app';
};
const roleOf = (r: Reply): string | undefined =>
  (r.data.user as Json | undefined)?.role as string | undefined;

// ---------------------------------------------------------------- pages
function loginPage() {
  const email = field('email', 'College email', {
    type: 'email',
    autocomplete: 'username',
    required: true,
    autofocus: true,
    value: params.get('email') ?? '',
  });
  const pw = field('password', 'Password', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
  });
  const form = h(
    'form',
    { class: 'auth-form', novalidate: true },
    email.wrap,
    pw.wrap,
    submitButton('Log in'),
  );
  const extra = h(
    'p',
    { class: 'auth-links' },
    link('/forgot', 'Forgot password?'),
    ' · ',
    link('/signup', 'Create an account'),
  );
  const demo = demoMode
    ? h(
        'div',
        { class: 'auth-demo' },
        h('span', { class: 'badge badge-demo' }, 'DEMO MODE'),
        h('button', { type: 'button', class: 'btn ghost sm', id: 'enter-demo' }, 'Switch between demo users'),
      )
    : null;
  const msg = card(
    'Log in',
    params.get('verified') ? 'Email verified. You can log in now.' : 'Welcome back.',
    form,
    extra,
    demo,
  );
  demo?.querySelector('#enter-demo')?.addEventListener('click', () => {
    localStorage.setItem('cp-demo', '1');
    go('/app/chat');
  });
  onSubmit(form, msg, async () => {
    const r = await api('/auth/login', 'POST', { email: value('email'), password: value('password') });
    if (r.ok && r.data.access_token) return go(home(roleOf(r)));
    if (r.ok && r.data.mfa_required) return secondStep(r.data.mfa_token as string);
    if (r.ok && r.data.mfa_setup_required) return forcedSetup(r.data.setup_token as string);
    if (r.data.error === 'email_not_verified')
      return go('/verify-email?email=' + encodeURIComponent(value('email')));
    return r;
  });
}

function secondStep(mfaToken: string) {
  const code = field(
    'code',
    'Authentication code',
    { inputmode: 'text', autocomplete: 'one-time-code', required: true, autofocus: true },
    'From your authenticator app, or one of your backup codes.',
  );
  const form = h('form', { class: 'auth-form' }, code.wrap, submitButton('Verify'));
  const msg = card('Two-step verification', 'Enter the 6-digit code from your authenticator app.', form);
  onSubmit(form, msg, async () => {
    const r = await api('/auth/login/2fa', 'POST', { mfa_token: mfaToken, code: value('code') });
    if (r.ok) return go(home(roleOf(r)));
    return r;
  });
}

/** Administrators must turn on two-factor before they get a session. */
async function forcedSetup(setupToken: string) {
  const msg = card('Set up two-factor', 'Administrator accounts must use an authenticator app.');
  const s = await api('/auth/2fa/setup', 'POST', {}, setupToken);
  if (!s.ok) return message(msg, String(s.data.message ?? 'Could not start the setup.'));
  const code = field('code', 'Code from the app', {
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    required: true,
    maxlength: '6',
  });
  const form = h(
    'form',
    { class: 'auth-form' },
    h('img', {
      class: 'qr',
      alt: 'QR code for your authenticator app',
      src: s.data.qr as string,
      width: '192',
      height: '192',
    }),
    h(
      'p',
      { class: 'auth-hint' },
      'Cannot scan? Enter this key by hand: ',
      h('code', {}, s.data.secret as string),
    ),
    code.wrap,
    submitButton('Turn on and continue'),
  );
  root.querySelector('.auth-card')!.append(form);
  onSubmit(form, msg, async () => {
    const r = await api('/auth/2fa/enable', 'POST', { code: value('code') }, setupToken);
    if (!r.ok) return r;
    showBackupCodes(r.data.backup_codes as string[], () => go(home(roleOf(r))));
  });
}

function showBackupCodes(codes: string[], done: () => void) {
  const list = h('ul', { class: 'backup-codes' }, ...codes.map((c) => h('li', {}, h('code', {}, c))));
  const btn = h('button', { type: 'button', class: 'btn primary auth-submit' }, 'I saved them');
  btn.addEventListener('click', done);
  card(
    'Save your backup codes',
    'Each code works once if you lose your phone. They are shown only now.',
    list,
    btn,
  );
}

function signupPage() {
  const name = field('name', 'Full name', {
    autocomplete: 'name',
    required: true,
    autofocus: true,
    maxlength: '80',
  });
  const email = field('email', 'College email', { type: 'email', autocomplete: 'username', required: true });
  const phone = field('phone', 'Mobile number (+91)', {
    type: 'tel',
    autocomplete: 'tel-national',
    inputmode: 'numeric',
    required: true,
    placeholder: '98765 43210',
  });
  const pw = field('password', 'Password', {
    type: 'password',
    autocomplete: 'new-password',
    required: true,
  });
  const role = h(
    'fieldset',
    { class: 'auth-roles' },
    h('legend', {}, 'I am a'),
    h(
      'label',
      {},
      h('input', { type: 'radio', name: 'role_request', value: 'student', checked: true }),
      ' Student',
    ),
    h(
      'label',
      {},
      h('input', { type: 'radio', name: 'role_request', value: 'organizer' }),
      ' Event organizer ',
      h('small', { class: 'auth-hint' }, '(an administrator approves this)'),
    ),
  );
  const form = h(
    'form',
    { class: 'auth-form', novalidate: true },
    name.wrap,
    email.wrap,
    phone.wrap,
    pw.wrap,
    strengthMeter(pw.input),
    role,
    submitButton('Create account'),
  );
  const msg = card(
    'Create your account',
    'Register for events, get reminders and tickets.',
    form,
    h('p', { class: 'auth-links' }, 'Already have an account? ', link('/login', 'Log in')),
  );
  onSubmit(form, msg, async () => {
    const picked = (form.querySelector('input[name=role_request]:checked') as HTMLInputElement).value;
    const r = await api('/auth/signup', 'POST', {
      name: value('name'),
      email: value('email'),
      phone: value('phone'),
      password: value('password'),
      role_request: picked,
    });
    if (r.ok) return go('/verify-email?email=' + encodeURIComponent(value('email')) + '&sent=1');
    return r;
  });
}

function verifyEmailPage() {
  const email = field('email', 'Email', {
    type: 'email',
    autocomplete: 'username',
    required: true,
    value: params.get('email') ?? '',
  });
  const code = field(
    'code',
    '6-digit code',
    { inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: '6', autofocus: true },
    'The code is valid for 10 minutes. You have 5 tries.',
  );
  const resend = h('button', { type: 'button', class: 'btn ghost sm' }, 'Send a new code');
  const form = h('form', { class: 'auth-form' }, email.wrap, code.wrap, submitButton('Verify email'), resend);
  const msg = card(
    'Verify your email',
    params.get('sent') ? 'We sent a 6-digit code to your email.' : 'Enter the code we emailed you.',
    form,
  );
  onSubmit(form, msg, async () => {
    const r = await api('/auth/verify-email', 'POST', { email: value('email'), code: value('code') });
    if (r.ok) return go('/login?verified=1&email=' + encodeURIComponent(value('email')));
    return r;
  });
  cooldown(resend, 60, async () => {
    await api('/auth/verify-email/resend', 'POST', { email: value('email') });
    message(msg, 'If the account needs verification, a new code is on its way.', 'ok');
  });
}

/** A button that can be used once per `seconds`, showing the countdown. */
function cooldown(btn: HTMLButtonElement, seconds: number, run: () => Promise<void>) {
  const label = btn.textContent!;
  let left = seconds;
  const tick = () => {
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `${label} (${left}s)` : label;
    if (left-- > 0) setTimeout(tick, 1000);
  };
  tick();
  btn.addEventListener('click', () => {
    left = seconds;
    tick();
    void run();
  });
}

async function needLogin(): Promise<boolean> {
  if (getToken()) return true;
  const me = await silentRefresh(AUTH);
  if (!me) go('/login');
  return !!me;
}

async function verifyPhonePage() {
  if (!(await needLogin())) return;
  const code = field('code', '6-digit code', {
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    required: true,
    maxlength: '6',
  });
  const send = h('button', { type: 'button', class: 'btn' }, 'Send code by SMS');
  const form = h('form', { class: 'auth-form' }, send, code.wrap, submitButton('Verify phone'));
  const msg = card('Verify your phone', 'We will text a 6-digit code to the number on your profile.', form);
  send.addEventListener('click', () => {
    void api('/auth/verify-phone/send', 'POST', {}).then((r) =>
      message(msg, r.ok ? 'Code sent.' : String(r.data.message ?? 'Could not send.'), r.ok ? 'ok' : 'error'),
    );
  });
  onSubmit(form, msg, async () => {
    const r = await api('/auth/verify-phone/confirm', 'POST', { code: value('code') });
    if (r.ok) return go('/profile');
    return r;
  });
}

function forgotPage() {
  const email = field('email', 'College email', {
    type: 'email',
    autocomplete: 'username',
    required: true,
    autofocus: true,
  });
  const form = h('form', { class: 'auth-form' }, email.wrap, submitButton('Send reset code'));
  const msg = card(
    'Forgot password',
    'We will email you a 6-digit code.',
    form,
    h('p', { class: 'auth-links' }, link('/login', 'Back to log in')),
  );
  onSubmit(form, msg, async () => {
    const r = await api('/auth/forgot', 'POST', { email: value('email') });
    if (r.ok) return go('/reset?email=' + encodeURIComponent(value('email')));
    return r;
  });
}

function resetPage() {
  const email = field('email', 'Email', {
    type: 'email',
    autocomplete: 'username',
    required: true,
    value: params.get('email') ?? '',
  });
  const code = field('code', '6-digit code', {
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    required: true,
    maxlength: '6',
    autofocus: true,
  });
  const pw = field('password', 'New password', {
    type: 'password',
    autocomplete: 'new-password',
    required: true,
  });
  const form = h(
    'form',
    { class: 'auth-form' },
    email.wrap,
    code.wrap,
    pw.wrap,
    strengthMeter(pw.input),
    submitButton('Set new password'),
  );
  const msg = card('Reset password', 'Enter the code from your email and choose a new password.', form);
  onSubmit(form, msg, async () => {
    const r = await api('/auth/reset', 'POST', {
      email: value('email'),
      code: value('code'),
      new_password: value('password'),
    });
    if (r.ok) return go('/login?email=' + encodeURIComponent(value('email')));
    return r;
  });
}

async function profilePage() {
  if (!(await needLogin())) return;
  const me = (await api('/auth/me')).data.user as Json;
  const sessions = (await api('/auth/sessions')).data.sessions as Json[];
  const nameF = field('name', 'Name', { required: true, value: me.name as string, maxlength: '80' });
  const phoneF = field('phone', 'Mobile number', { type: 'tel', value: (me.phone as string) ?? '' });
  const profile = h('form', { class: 'auth-form' }, nameF.wrap, phoneF.wrap, submitButton('Save profile'));
  const facts = h(
    'dl',
    { class: 'auth-facts' },
    ...[
      ['Email', `${me.email}${me.email_verified ? ' (verified)' : ' (not verified)'}`],
      ['Phone', me.phone ? `${me.phone}${me.phone_verified ? ' (verified)' : ' (not verified)'}` : 'none'],
      [
        'Role',
        `${me.role}${me.requested_role === 'organizer' && me.role === 'student' ? ' (organizer request pending)' : ''}`,
      ],
    ].flatMap(([k, v]) => [h('dt', {}, k!), h('dd', {}, v!)]),
  );
  const msg = card(
    'Profile',
    null,
    facts,
    !me.phone_verified && me.phone ? link('/verify-phone', 'Verify your phone') : null,
    profile,
  );
  onSubmit(profile, msg, async () => {
    const r = await api('/auth/me', 'PATCH', {
      name: value('name'),
      ...(value('phone') ? { phone: value('phone') } : {}),
    });
    if (r.ok) message(msg, 'Saved.', 'ok');
    return r.ok ? undefined : r;
  });

  const body = root.querySelector('.auth-card')!;
  // organizer access (students only)
  if (me.role === 'student') {
    const last = ((await api('/api/me/role-request')).data.request ?? null) as Json | null;
    const sec = h('section', { class: 'auth-section' }, h('h2', {}, 'Organizer access'));
    if (last && last.status === 'pending')
      sec.append(
        h('p', {}, 'Your request is waiting for an administrator: ', h('em', {}, String(last.reason))),
      );
    else {
      if (last)
        sec.append(
          h(
            'p',
            { class: 'auth-hint' },
            `Your last request was ${String(last.status)}${last.note ? ': ' + String(last.note) : ''}.`,
          ),
        );
      const why = h('textarea', { id: 'why', class: 'input', rows: '3', maxlength: '500', required: true });
      const form = h(
        'form',
        { class: 'auth-form' },
        h(
          'div',
          { class: 'auth-field' },
          h('label', { for: 'why' }, 'Why do you need organizer access?'),
          why,
        ),
        submitButton('Request organizer access'),
      );
      onSubmit(form, msg, async () => {
        const r = await api('/api/me/role-request', 'POST', { reason: value('why') });
        if (r.ok) return go('/profile');
        return r;
      });
      sec.append(form);
    }
    body.append(sec);
  }

  // password
  const cur = field('cur', 'Current password', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
  });
  const nw = field('new', 'New password', { type: 'password', autocomplete: 'new-password', required: true });
  const pwForm = h(
    'form',
    { class: 'auth-form' },
    h('h2', {}, 'Change password'),
    cur.wrap,
    nw.wrap,
    strengthMeter(nw.input),
    submitButton('Change password'),
  );
  onSubmit(pwForm, msg, async () => {
    const r = await api('/auth/password', 'POST', {
      current_password: value('cur'),
      new_password: value('new'),
    });
    if (r.ok) message(msg, 'Password changed. Your other devices were signed out.', 'ok');
    return r.ok ? undefined : r;
  });
  body.append(pwForm);

  // two-factor
  const twofa = h('section', { class: 'auth-section' }, h('h2', {}, 'Two-factor authentication'));
  if (me.totp_enabled) {
    twofa.append(h('p', {}, `On. ${me.backup_codes_left} backup codes left.`));
    if (me.role !== 'admin') {
      const pw = field('off-pw', 'Password', {
        type: 'password',
        autocomplete: 'current-password',
        required: true,
      });
      const c = field('off-code', 'Authenticator code', { inputmode: 'numeric', required: true });
      const off = h('form', { class: 'auth-form' }, pw.wrap, c.wrap, submitButton('Turn off'));
      onSubmit(off, msg, async () => {
        const r = await api('/auth/2fa/disable', 'POST', {
          password: value('off-pw'),
          code: value('off-code'),
        });
        if (r.ok) go('/profile');
        return r.ok ? undefined : r;
      });
      twofa.append(off);
    } else twofa.append(h('p', { class: 'auth-hint' }, 'Mandatory for administrators.'));
  } else {
    const start = h('button', { type: 'button', class: 'btn' }, 'Set up an authenticator app');
    start.addEventListener('click', () => {
      void api('/auth/2fa/setup', 'POST', {}).then((s) => {
        if (!s.ok) return message(msg, String(s.data.message));
        const c = field('en-code', 'Code from the app', {
          inputmode: 'numeric',
          required: true,
          maxlength: '6',
        });
        const f = h(
          'form',
          { class: 'auth-form' },
          h('img', {
            class: 'qr',
            alt: 'QR code for your authenticator app',
            src: s.data.qr as string,
            width: '192',
            height: '192',
          }),
          h('p', { class: 'auth-hint' }, 'Or enter this key: ', h('code', {}, s.data.secret as string)),
          c.wrap,
          submitButton('Turn on'),
        );
        twofa.replaceChildren(h('h2', {}, 'Two-factor authentication'), f);
        onSubmit(f, msg, async () => {
          const r = await api('/auth/2fa/enable', 'POST', { code: value('en-code') });
          if (!r.ok) return r;
          showBackupCodes(r.data.backup_codes as string[], () => go('/profile'));
        });
      });
    });
    twofa.append(
      h('p', { class: 'auth-hint' }, 'Optional for students and organizers, required for administrators.'),
      start,
    );
  }
  body.append(twofa);

  // devices
  const list = h('ul', { class: 'devices' });
  for (const s of sessions) {
    const rev = h(
      'button',
      { type: 'button', class: 'btn ghost sm' },
      s.current ? 'This device' : 'Sign out',
    );
    if (s.current) rev.disabled = true;
    else
      rev.addEventListener(
        'click',
        () => void api(`/auth/sessions/${s.id}`, 'DELETE').then(() => go('/profile')),
      );
    list.append(
      h(
        'li',
        {},
        h(
          'span',
          {},
          `${s.label} · ${s.ip} · last active ${new Date(s.last_seen as string).toLocaleString()}`,
        ),
        rev,
      ),
    );
  }
  body.append(
    h('section', { class: 'auth-section' }, h('h2', {}, 'Where you are signed in'), list),
    h('p', { class: 'auth-links' }, link('/app', 'Back to CampusPulse')),
  );
}

// ---------------------------------------------------------------- boot
async function main() {
  const sky = document.getElementById('sky');
  if (sky) mountSky(sky, document.getElementById('sky-badge') ?? undefined);
  const skyM = document.getElementById('sky-mobile');
  if (skyM) mountSky(skyM);
  const cfg = (await (await fetch('/api/config')).json()) as { authUrl: string | null; demoMode: boolean };
  if (!cfg.authUrl)
    return void card('Accounts unavailable', 'This host runs without an account API (MCP_TRANSPORT=stdio).');
  AUTH = apiBase(cfg.authUrl);
  demoMode = cfg.demoMode;
  setToken(undefined);
  const pages: Record<string, () => void | Promise<void>> = {
    '/login': loginPage,
    '/signup': signupPage,
    '/verify-email': verifyEmailPage,
    '/verify-phone': verifyPhonePage,
    '/forgot': forgotPage,
    '/reset': resetPage,
    '/profile': profilePage,
  };
  await (pages[location.pathname] ?? loginPage)();
}
void main();
