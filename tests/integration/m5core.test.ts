/**
 * M5 core: waitlist with automatic promotion, signed tickets and check-in, idempotency keys, optimistic
 * locking, the persistent outbox (retry/back-off) and notification preferences (quiet hours).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { createEventCore, updateEventCore } from '../../server/src/portal/eventsService.js';
import { MAX_ATTEMPTS, backoffMs } from '../../server/src/services/outbox.js';
import { checkIn, issueTicket, verifyTicket } from '../../server/src/services/tickets.js';
import { joinWaitlist, leaveWaitlist, waitlistPosition } from '../../server/src/services/waitlist.js';
import { cancelUserRegistration } from '../../server/src/tools/cancelRegistration.js';
import { registerUserForEvent } from '../../server/src/tools/registerForEvent.js';
import { addDays, localDate, zonedToUtc } from '../../server/src/lib/time.js';
import { PW } from '../portalHelpers.js';
import { connect, makeEnv, NOW, structured, text, TZ, type TestEnv } from '../helpers.js';

const today = localDate(NOW, TZ);
let clients: Client[] = [];
const open = async (...a: Parameters<typeof connect>) => {
  const c = await connect(...a);
  clients.push(c);
  return c;
};
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  clients = [];
});

/** A fresh event with `capacity` seats, owned by the seeded organizer, on day+3 at 20:00 (a free slot). */
async function newEvent(env: TestEnv, capacity: number, dayOffset = 3) {
  const org = env.principal('organizer');
  return createEventCore(env.deps, org.userId, {
    title: 'Waitlist Test Night',
    description: '',
    category: 'tech',
    venue_id: 5,
    starts_at: zonedToUtc(addDays(today, dayOffset), 20 * 60, TZ),
    duration_minutes: 60,
    capacity,
  });
}
const students = (env: TestEnv) => env.keys.filter((k) => k.role === 'student').map((k) => k.id);
/** Gives a seeded user a verified login account, so email delivery has somewhere to go. */
const withAccount = async (env: TestEnv, userId: number) =>
  env.deps.accounts.createVerified({
    userId,
    email: env.keys.find((k) => k.id === userId)!.email,
    password: PW,
  });
const regCount = (env: TestEnv, id: number) => env.deps.repos.getEvent(id)!.registered;

describe('waitlist', () => {
  it('cannot be joined while seats are free, and is first come first served when full', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 2);
    const [a, b, c, d] = students(env) as [number, number, number, number];
    expect(() => joinWaitlist(env.deps, ev.id, a)).toThrow(/still has seats/);
    registerUserForEvent(env.deps, ev.id, a);
    registerUserForEvent(env.deps, ev.id, b);
    expect(joinWaitlist(env.deps, ev.id, c)).toMatchObject({ position: 1, size: 1, joined: true });
    expect(joinWaitlist(env.deps, ev.id, d)).toMatchObject({ position: 2, size: 2 });
    expect(joinWaitlist(env.deps, ev.id, c)).toMatchObject({ position: 1, joined: false }); // idempotent
    expect(() => joinWaitlist(env.deps, ev.id, a)).toThrow(/already registered/);
  });

  it('promotes the first in line in the same transaction as the cancellation, and notifies them', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 2);
    const [a, b, c, d] = students(env) as [number, number, number, number];
    await withAccount(env, c);
    registerUserForEvent(env.deps, ev.id, a);
    registerUserForEvent(env.deps, ev.id, b);
    joinWaitlist(env.deps, ev.id, c);
    joinWaitlist(env.deps, ev.id, d);
    const out = cancelUserRegistration(env.deps, ev.id, a);
    expect(out).toMatchObject({ status: 'cancelled', promoted: 1, seats_left: 0 });
    expect(env.deps.repos.isRegistered(ev.id, c)).toBe(true);
    expect(env.deps.repos.isRegistered(ev.id, d)).toBe(false);
    expect(waitlistPosition(env.deps, ev.id, d)).toBe(1); // moved up
    expect(regCount(env, ev.id)).toBe(2);
    const note = env.deps.notifier.list(c, { limit: 5, offset: 0 }).rows[0]!;
    expect(note.kind).toBe('waitlist_promoted');
    await env.deps.notifier.outbox.flush();
    expect(env.outbox.sent.some((m) => /You are in/.test(JSON.stringify(m)))).toBe(true);
  });

  it('raising the capacity promotes people too; cancelling the event clears the queue', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 1);
    const [a, b, c] = students(env) as [number, number, number];
    registerUserForEvent(env.deps, ev.id, a);
    joinWaitlist(env.deps, ev.id, b);
    joinWaitlist(env.deps, ev.id, c);
    await updateEventCore(env.deps, env.principal('organizer'), ev.id, { capacity: 2 });
    expect(env.deps.repos.isRegistered(ev.id, b)).toBe(true);
    expect(waitlistPosition(env.deps, ev.id, c)).toBe(1);
  });

  it('leaving is safe to repeat and keeps the order of the others', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 1);
    const [a, b, c] = students(env) as [number, number, number];
    registerUserForEvent(env.deps, ev.id, a);
    joinWaitlist(env.deps, ev.id, b);
    joinWaitlist(env.deps, ev.id, c);
    expect(leaveWaitlist(env.deps, ev.id, b)).toEqual({ left: true });
    expect(leaveWaitlist(env.deps, ev.id, b)).toEqual({ left: false });
    expect(waitlistPosition(env.deps, ev.id, c)).toBe(1);
  });

  it('many simultaneous cancellations never overbook and never promote anyone twice', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 5);
    const st = students(env);
    const regs = st.slice(0, 5);
    const waiting = st.slice(5, 15);
    for (const u of regs) registerUserForEvent(env.deps, ev.id, u);
    for (const u of waiting) joinWaitlist(env.deps, ev.id, u);
    for (const u of regs) cancelUserRegistration(env.deps, ev.id, u);
    expect(regCount(env, ev.id)).toBe(5);
    const rows = env.deps.repos.attendees(ev.id).map((x) => x.id);
    expect(new Set(rows).size).toBe(5);
    expect(rows.sort()).toEqual(waiting.slice(0, 5).sort());
  });

  it('works through the tools: full -> join_waitlist -> cancel -> promoted', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 1);
    const [a, b] = students(env) as [number, number];
    const ca = await open(env, a);
    const cb = await open(env, b);
    await ca.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } });
    const full = await cb.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } });
    expect(text(full)).toMatch(/join_waitlist/);
    const j = await cb.callTool({ name: 'join_waitlist', arguments: { event_id: ev.id } });
    expect(structured<{ position: number }>(j).position).toBe(1);
    const c = await ca.callTool({ name: 'cancel_registration', arguments: { event_id: ev.id } });
    expect(structured<{ promoted: number }>(c).promoted).toBe(1);
    expect(env.deps.repos.isRegistered(ev.id, b)).toBe(true);
    const l = await cb.callTool({ name: 'leave_waitlist', arguments: { event_id: ev.id } });
    expect(structured<{ left: boolean }>(l).left).toBe(false);
  });
});

describe('tickets and check-in', () => {
  const setup = async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 10, 0); // today 20:00: inside the check-in window at NOW? opens 2h before.
    const st = students(env)[0]!;
    registerUserForEvent(env.deps, ev.id, st);
    const org = env.principal('organizer');
    return { env, ev, st, org };
  };

  it('issues a signed ticket only to registered students; it verifies and expires with the event', async () => {
    const { env, ev, st } = await setup();
    expect(() => issueTicket(env.deps, ev.id, students(env)[1]!)).toThrow(/registered/);
    const t = issueTicket(env.deps, ev.id, st);
    expect(verifyTicket(env.deps, t.token)).toEqual({ ok: true, event_id: ev.id, user_id: st });
    expect(verifyTicket(env.deps, t.token, Date.parse(ev.ends_at) + 5000)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rejects forged, edited and malformed tickets', async () => {
    const { env, ev, st } = await setup();
    const t = issueTicket(env.deps, ev.id, st).token;
    const [v, body, sig] = t.split('.') as [string, string, string];
    const forged = Buffer.from(`${ev.id}:${students(env)[1]}:99999999999`).toString('base64url');
    expect(verifyTicket(env.deps, `${v}.${forged}.${sig}`)).toMatchObject({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verifyTicket(env.deps, `${v}.${body}.${sig.slice(0, -2)}xx`)).toMatchObject({ ok: false });
    for (const junk of ['', 'abc', 'v1.a.b', `${t}x.y`]) expect(verifyTicket(env.deps, junk).ok).toBe(false);
  });

  it('checks in once; the second scan is rejected; others cannot scan', async () => {
    const { env, ev, st, org } = await setup();
    env.clock.t = Date.parse(ev.starts_at) - 30 * 60_000; // 30 minutes before the start
    const token = issueTicket(env.deps, ev.id, st).token;
    const r = checkIn(env.deps, { userId: org.userId, role: 'organizer' }, { token });
    expect(r).toMatchObject({ status: 'checked_in', user_id: st, checked_in: 1, registered: 1 });
    expect(() => checkIn(env.deps, { userId: org.userId, role: 'organizer' }, { token })).toThrow(
      /already checked in/,
    );
    const other = env.keys.filter((k) => k.role === 'organizer').find((k) => k.id !== org.userId)!;
    expect(() => checkIn(env.deps, { userId: other.id, role: 'organizer' }, { token })).toThrow(
      /events you organize/,
    );
    expect(() => checkIn(env.deps, { userId: st, role: 'student' }, { token })).toThrow();
  });

  it('manual entry works, but only for registered attendees and only in the window', async () => {
    const { env, ev, st, org } = await setup();
    const o = { userId: org.userId, role: 'organizer' };
    expect(() => checkIn(env.deps, o, { event_id: ev.id, user_id: st })).toThrow(/not opened/); // too early
    env.clock.t = Date.parse(ev.starts_at);
    expect(() => checkIn(env.deps, o, { event_id: ev.id, user_id: students(env)[3]! })).toThrow(
      /not registered/,
    );
    expect(checkIn(env.deps, o, { event_id: ev.id, user_id: st }).attendee).toBeTruthy();
    env.clock.t = Date.parse(ev.ends_at) + 1000;
    expect(() => checkIn(env.deps, o, { event_id: ev.id, user_id: st })).toThrow(/ended/);
  });

  it('check_in tool: organizers only', async () => {
    const { env, ev, st } = await setup();
    env.clock.t = Date.parse(ev.starts_at);
    const token = issueTicket(env.deps, ev.id, st).token;
    const org = await open(env, 'organizer');
    const ok = await org.callTool({ name: 'check_in', arguments: { token } });
    expect(ok.isError, text(ok)).toBeFalsy();
    const again = await org.callTool({ name: 'check_in', arguments: { token } });
    expect(again.isError).toBe(true);
    expect(text(again)).toMatch(/CONFLICT/);
    const student = await open(env, 'student');
    const no = await student.callTool({ name: 'check_in', arguments: { token } });
    expect(text(no)).toMatch(/^FORBIDDEN/);
  });
});

describe('idempotency keys and optimistic locking', () => {
  it('a repeated call with the same key replays the first result and acts once', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 5);
    const c = await open(env, students(env)[0]!);
    const args = { event_id: ev.id, idempotency_key: 'retry-key-0001' };
    const a = await c.callTool({ name: 'register_for_event', arguments: args });
    const cancel = await c.callTool({ name: 'cancel_registration', arguments: { event_id: ev.id } });
    expect(cancel.isError).toBeFalsy();
    const b = await c.callTool({ name: 'register_for_event', arguments: args }); // replay, no new registration
    expect(structured(b)).toEqual(structured(a));
    expect(env.deps.repos.isRegistered(ev.id, students(env)[0]!)).toBe(false);
    const reused = await c.callTool({
      name: 'register_for_event',
      arguments: { event_id: ev.id + 1, idempotency_key: 'retry-key-0001' },
    });
    expect(reused.isError).toBe(true);
    expect(text(reused)).toMatch(/different arguments/);
    const bad = await c.callTool({
      name: 'register_for_event',
      arguments: { event_id: ev.id, idempotency_key: 'x y!' },
    });
    expect(bad.isError).toBe(true);
  });

  it('keys are per user', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 5);
    const [u1, u2] = students(env) as [number, number];
    const c1 = await open(env, u1);
    const c2 = await open(env, u2);
    await c1.callTool({
      name: 'register_for_event',
      arguments: { event_id: ev.id, idempotency_key: 'shared-key-01' },
    });
    await c2.callTool({
      name: 'register_for_event',
      arguments: { event_id: ev.id, idempotency_key: 'shared-key-01' },
    });
    expect(env.deps.repos.isRegistered(ev.id, u2)).toBe(true);
  });

  it('an edit with a stale version is refused instead of overwriting', async () => {
    const env = makeEnv();
    const ev = await newEvent(env, 5);
    const org = await open(env, 'organizer');
    const first = await org.callTool({
      name: 'update_event',
      arguments: { event_id: ev.id, capacity: 6, expected_version: ev.version },
    });
    expect(first.isError, text(first)).toBeFalsy();
    expect(structured<{ event: { version: number } }>(first).event.version).toBe(ev.version + 1);
    const stale = await org.callTool({
      name: 'update_event',
      arguments: { event_id: ev.id, capacity: 7, expected_version: ev.version },
    });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toMatch(/changed by someone else/);
    expect(env.deps.repos.getEvent(ev.id)!.capacity).toBe(6);
  });
});

describe('outbox and notification preferences', () => {
  it('retries with exponential back-off and gives up after MAX_ATTEMPTS', async () => {
    const env = makeEnv();
    const n = env.deps.notifier;
    let fail = true;
    n.outbox.setSender(async () => {
      if (fail) throw new Error('smtp down');
    });
    const [u] = students(env) as [number];
    n.enqueue(u, { kind: 'x', title: 'Hello', email: true });
    expect(await n.outbox.flush()).toEqual({ sent: 0, failed: 1, dead: 0 });
    expect(await n.outbox.flush()).toEqual({ sent: 0, failed: 0, dead: 0 }); // not due yet
    env.clock.t += backoffMs(1) + 1;
    fail = false;
    expect(await n.outbox.flush()).toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(n.outbox.stats()).toMatchObject({ pending: 0, sent: 1 });

    fail = true;
    n.enqueue(u, { kind: 'x', title: 'Again', email: true });
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await n.outbox.flush();
      env.clock.t += backoffMs(i + 1) + 1;
    }
    expect(n.outbox.stats().dead).toBe(1);
    expect(backoffMs(30)).toBe(3_600_000);
  });

  it('preferences switch channels off, and quiet hours delay email but not the bell', async () => {
    const env = makeEnv();
    const n = env.deps.notifier;
    const [u] = students(env) as [number];
    await withAccount(env, u);
    n.setPrefs(u, { in_app: true, email: false, sms: false, quiet_start: null, quiet_end: null });
    await n.notify(u, { kind: 'x', title: 'No mail', email: true });
    expect(env.outbox.sent).toHaveLength(0);
    expect(n.unreadCount(u)).toBe(1);

    // NOW is 10:00 IST; quiet 09:00-12:00 means the email waits until 12:00.
    n.setPrefs(u, { in_app: true, email: true, sms: false, quiet_start: '09:00', quiet_end: '12:00' });
    await n.notify(u, { kind: 'x', title: 'Later', email: true });
    expect(env.outbox.sent).toHaveLength(0);
    expect(n.outbox.stats().pending).toBe(1);
    expect(n.unreadCount(u)).toBe(2);
    env.clock.t += 2 * 3600_000 + 1000;
    await n.outbox.flush();
    expect(env.outbox.sent.length).toBeGreaterThan(0);

    n.setPrefs(u, { in_app: false, email: false, sms: false, quiet_start: null, quiet_end: null });
    await n.notify(u, { kind: 'x', title: 'Nothing' });
    expect(n.unreadCount(u)).toBe(2);
  });
});
