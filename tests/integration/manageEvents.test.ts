/**
 * update_event and cancel_event over MCP: the organizer who owns the event (or an admin) can change it,
 * nobody else can, cancelling is a two-step action, and every registered student is notified.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { connect, findEvent, makeEnv, structured, text, type TestEnv } from '../helpers.js';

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

/** An upcoming event owned by the seeded organizer with at least one registration. */
function ownedEvent(env: TestEnv, ownerId: number) {
  return findEvent(
    env,
    (e) => e.organizer_id === ownerId && e.registered > 0 && e.capacity > e.registered + 5,
  );
}
const notesFor = (env: TestEnv, kind: string) =>
  env.deps.repos.db.prepare('SELECT user_id, title FROM notifications WHERE kind = ?').all(kind) as Array<{
    user_id: number;
    title: string;
  }>;

describe('update_event', () => {
  it('changes capacity and title for the owner', async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const c = await open(env, 'organizer');
    const ev = ownedEvent(env, org.userId);
    const r = await c.callTool({
      name: 'update_event',
      arguments: { event_id: ev.id, capacity: ev.capacity + 5, title: 'Renamed by test' },
    });
    expect(r.isError, text(r)).toBeFalsy();
    const out = structured<{ event: { id: number; title: string; capacity: number } }>(r).event;
    expect(out).toMatchObject({ id: ev.id, title: 'Renamed by test', capacity: ev.capacity + 5 });
  });

  it('needs at least one field, and refuses capacity below the registered count', async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const c = await open(env, 'organizer');
    const ev = ownedEvent(env, org.userId);
    expect((await c.callTool({ name: 'update_event', arguments: { event_id: ev.id } })).isError).toBe(true);
    const low = await c.callTool({ name: 'update_event', arguments: { event_id: ev.id, capacity: 1 } });
    expect(low.isError).toBe(true);
  });

  it("refuses another organizer's event; an admin may edit any; a student has no such tool", async () => {
    const env = makeEnv();
    const owner = env.principal('organizer');
    const ev = ownedEvent(env, owner.userId);
    const other = await open(env, 'organizer');
    // The default organizer principal owns `ev`; find an event of the OTHER seeded organizer instead.
    const theirs = findEvent(env, (e) => e.organizer_id !== owner.userId);
    const denied = await other.callTool({
      name: 'update_event',
      arguments: { event_id: theirs.id, capacity: 99 },
    });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toMatch(/FORBIDDEN|only change events you organize/i);

    const admin = await open(env, 'admin');
    const ok = await admin.callTool({
      name: 'update_event',
      arguments: { event_id: theirs.id, capacity: theirs.capacity + 1 },
    });
    expect(ok.isError, text(ok)).toBeFalsy();

    const student = await open(env, 'student');
    const names = (await student.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('update_event');
    expect(names).not.toContain('cancel_event');
    expect(ev.id).toBeGreaterThan(0);
  });
});

describe('cancel_event', () => {
  it('asks for confirmation first and changes nothing', async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const c = await open(env, 'organizer');
    const ev = ownedEvent(env, org.userId);
    const r = await c.callTool({
      name: 'cancel_event',
      arguments: { event_id: ev.id, reason: 'Speaker is ill' },
    });
    expect(structured<{ status: string; registered: number }>(r)).toMatchObject({
      status: 'confirmation_required',
    });
    expect(notesFor(env, 'event_cancelled')).toHaveLength(0);
    expect(env.deps.repos.getEvent(ev.id)?.cancelled_at ?? null).toBeNull();
  });

  it('with confirm cancels, notifies every registered student once, and cannot be repeated', async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const c = await open(env, 'organizer');
    const ev = ownedEvent(env, org.userId);
    const r = await c.callTool({
      name: 'cancel_event',
      arguments: { event_id: ev.id, reason: 'Speaker is ill', confirm: true },
    });
    expect(r.isError, text(r)).toBeFalsy();
    const out = structured<{ status: string; registered: number; notified: number }>(r);
    expect(out.status).toBe('cancelled');
    expect(out.notified).toBe(ev.registered);
    expect(new Set(notesFor(env, 'event_cancelled').map((n) => n.user_id)).size).toBe(ev.registered);
    expect(env.deps.repos.getEvent(ev.id)?.cancelled_at).toBeTruthy();
    const again = await c.callTool({
      name: 'cancel_event',
      arguments: { event_id: ev.id, reason: 'x', confirm: true },
    });
    expect(again.isError).toBe(true);
  });

  it('is refused for an event the organizer does not own', async () => {
    const env = makeEnv();
    const owner = env.principal('organizer');
    const c = await open(env, 'organizer');
    const theirs = findEvent(env, (e) => e.organizer_id !== owner.userId);
    const r = await c.callTool({
      name: 'cancel_event',
      arguments: { event_id: theirs.id, reason: 'nope', confirm: true },
    });
    expect(r.isError).toBe(true);
    expect(env.deps.repos.getEvent(theirs.id)?.cancelled_at ?? null).toBeNull();
  });
});
