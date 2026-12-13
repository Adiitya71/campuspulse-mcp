import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { addDays, localDate, zonedToUtc } from '../../server/src/lib/time.js';
import { connect, findEvent, makeEnv, NOW, structured, text, TZ } from '../helpers.js';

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

describe('protocol surface', () => {
  it('tools/list is filtered by role', async () => {
    const env = makeEnv();
    const student = await open(env, 'student');
    const organizer = await open(env, 'organizer');
    const s = (await student.listTools()).tools.map((t) => t.name);
    const o = (await organizer.listTools()).tools.map((t) => t.name);
    expect(s).toEqual([
      'search_events',
      'get_event_details',
      'register_for_event',
      'cancel_registration',
      'my_registrations',
      'join_waitlist',
      'leave_waitlist',
    ]);
    expect(o).toEqual([
      'search_events',
      'get_event_details',
      'register_for_event',
      'cancel_registration',
      'my_registrations',
      'join_waitlist',
      'leave_waitlist',
      'create_event',
      'update_event',
      'cancel_event',
      'check_in',
      'suggest_best_slot',
      'event_analytics',
    ]);
  });

  it('tool input schemas reject unknown fields and carry limits', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const t = (await c.listTools()).tools.find((x) => x.name === 'create_event')!;
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect((t.inputSchema.properties as Record<string, { maxLength?: number }>).title!.maxLength).toBe(120);
    expect(t.outputSchema).toBeDefined();
  });

  it('resources/list, templates and prompts/list are filtered by role', async () => {
    const env = makeEnv();
    const student = await open(env, 'student');
    const admin = await open(env, 'admin');
    const sRes = (await student.listResources()).resources.map((r) => r.uri);
    const aRes = (await admin.listResources()).resources.map((r) => r.uri);
    expect(sRes).toContain('campus://venues');
    expect(sRes).toContain('campus://policies/event-rules');
    expect(sRes).not.toContain('campus://audit/recent');
    expect(sRes).toContain('ui://campuspulse/events.html');
    expect(sRes).not.toContain('ui://campuspulse/dashboard.html');
    expect(aRes).toContain('campus://audit/recent');
    expect(sRes.some((u) => u.startsWith('campus://events/'))).toBe(true);
    const templates = (await student.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate);
    expect(templates).toEqual(['campus://events/{id}']);
    expect((await student.listPrompts()).prompts.map((p) => p.name)).toEqual(['weekly_digest']);
    expect((await admin.listPrompts()).prompts.map((p) => p.name).sort()).toEqual([
      'plan_event',
      'weekly_digest',
    ]);
  });

  it('reads data resources', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const venues = JSON.parse(
      ((await c.readResource({ uri: 'campus://venues' })).contents[0] as { text: string }).text,
    );
    expect(venues).toHaveLength(8);
    const rules = (await c.readResource({ uri: 'campus://policies/event-rules' })).contents[0] as {
      text: string;
      mimeType: string;
    };
    expect(rules.mimeType).toBe('text/markdown');
    expect(rules.text).toContain('90 days');
    const ev = findEvent(env, () => true);
    const one = JSON.parse(
      ((await c.readResource({ uri: `campus://events/${ev.id}` })).contents[0] as { text: string }).text,
    );
    expect(one.id).toBe(ev.id);
    await expect(c.readResource({ uri: 'campus://events/999999' })).rejects.toThrow(/NOT_FOUND/);
  });

  it('audit resource is admin-only', async () => {
    const env = makeEnv();
    const student = await open(env, 'student');
    await expect(student.readResource({ uri: 'campus://audit/recent' })).rejects.toThrow(/FORBIDDEN/);
    const admin = await open(env, 'admin');
    await admin.callTool({ name: 'search_events', arguments: {} });
    const audit = JSON.parse(
      ((await admin.readResource({ uri: 'campus://audit/recent' })).contents[0] as { text: string }).text,
    );
    expect(audit[0]).toMatchObject({ tool: 'search_events', outcome: 'ok' });
  });

  it('prompts/get renders plan_event and weekly_digest', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const p = await c.getPrompt({
      name: 'plan_event',
      arguments: {
        topic: 'Robotics expo',
        expected_size: '150',
        preferred_dates: '2026-12-18 to 2026-12-20',
      },
    });
    const msg = (p.messages[0]!.content as { text: string }).text;
    expect(msg).toContain('suggest_best_slot');
    expect(msg).toContain('create_event');
    const d = await c.getPrompt({ name: 'weekly_digest', arguments: {} });
    expect((d.messages[0]!.content as { text: string }).text).toContain(`from=${today}`);
    await expect(
      c.getPrompt({
        name: 'plan_event',
        arguments: { topic: 'x', expected_size: 'lots', preferred_dates: '' },
      }),
    ).rejects.toThrow();
  });
});

describe('search_events', () => {
  it('returns upcoming events with seats and weather for outdoor ones', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const r = await c.callTool({ name: 'search_events', arguments: { page_size: 50 } });
    expect(r.isError).toBeFalsy();
    const s = structured<{
      events: Array<{
        starts_at: string;
        ends_at: string;
        outdoor: boolean;
        seats_left: number;
        weather?: { available: boolean };
      }>;
      total: number;
    }>(r);
    expect(s.total).toBeGreaterThanOrEqual(40);
    expect(s.events.every((e) => e.ends_at >= NOW.toISOString())).toBe(true);
    const outdoor = s.events.filter((e) => e.outdoor);
    expect(outdoor.length).toBeGreaterThan(0);
    expect(outdoor.every((e) => e.weather !== undefined)).toBe(true);
    expect(s.events.filter((e) => !e.outdoor).every((e) => e.weather === undefined)).toBe(true);
    expect(env.fetch.calls).toBe(1); // cached per coordinate
  });

  it('filters by text, category, venue and date; paginates', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const byText = structured<{ events: Array<{ title: string }> }>(
      await c.callTool({ name: 'search_events', arguments: { query: 'garba' } }),
    );
    expect(byText.events.length).toBeGreaterThan(0);
    expect(byText.events.every((e) => /garba/i.test(e.title))).toBe(true);
    const byCat = structured<{ events: Array<{ category: string }> }>(
      await c.callTool({ name: 'search_events', arguments: { category: 'sports', page_size: 50 } }),
    );
    expect(byCat.events.every((e) => e.category === 'sports')).toBe(true);
    const byVenue = structured<{ events: Array<{ venue: { id: number } }> }>(
      await c.callTool({ name: 'search_events', arguments: { venue_id: 1, page_size: 50 } }),
    );
    expect(byVenue.events.every((e) => e.venue.id === 1)).toBe(true);
    const range = structured<{ events: Array<{ starts_at: string }> }>(
      await c.callTool({
        name: 'search_events',
        arguments: { from: addDays(today, 5), to: addDays(today, 9), page_size: 50 },
      }),
    );
    expect(range.events.every((e) => e.starts_at <= `${addDays(today, 9)}T23:59:59.999Z`)).toBe(true);
    const p1 = structured<{ events: Array<{ id: number }>; total_pages: number }>(
      await c.callTool({ name: 'search_events', arguments: { page: 1, page_size: 5 } }),
    );
    const p2 = structured<{ events: Array<{ id: number }> }>(
      await c.callTool({ name: 'search_events', arguments: { page: 2, page_size: 5 } }),
    );
    expect(p1.events).toHaveLength(5);
    expect(p1.total_pages).toBeGreaterThan(1);
    expect(p1.events.map((e) => e.id)).not.toEqual(p2.events.map((e) => e.id));
    const past = structured<{ total: number }>(
      await c.callTool({ name: 'search_events', arguments: { include_past: true, page_size: 1 } }),
    );
    const future = structured<{ total: number }>(
      await c.callTool({ name: 'search_events', arguments: { page_size: 1 } }),
    );
    expect(past.total).toBeGreaterThan(future.total);
  });

  it('treats LIKE wildcards literally and returns empty results politely', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const r = await c.callTool({ name: 'search_events', arguments: { query: '%_%' } });
    expect(structured<{ total: number }>(r).total).toBe(0);
    expect(text(r)).toMatch(/No events match/);
  });

  it('rejects invalid inputs', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    for (const args of [
      { category: 'party' },
      { page_size: 500 },
      { page: 0 },
      { from: 'next tuesday' },
      { query: 'x'.repeat(101) },
      { unknown_field: 1 },
      { from: '2026-12-20', to: '2026-12-10' },
      { from: '2026-02-30' },
    ]) {
      const r = await c.callTool({ name: 'search_events', arguments: args });
      expect(r.isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe('get_event_details', () => {
  it('returns details incl. weather for outdoor events', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const ev = findEvent(env, (e) => e.outdoor === 1);
    const r = await c.callTool({ name: 'get_event_details', arguments: { event_id: ev.id } });
    const s = structured<{
      event: { id: number; weather: { available: boolean; rain_probability: number } };
      registration_open: boolean;
    }>(r);
    expect(s.event.id).toBe(ev.id);
    expect(s.event.weather.available).toBe(true);
    expect(text(r)).toContain('Weather:');
  });

  it('degrades gracefully when the weather API is down', async () => {
    const env = makeEnv({ weather: 'down' });
    const c = await open(env, 'student');
    const ev = findEvent(env, (e) => e.outdoor === 1);
    const r = await c.callTool({ name: 'get_event_details', arguments: { event_id: ev.id } });
    expect(r.isError).toBeFalsy();
    const w = structured<{ event: { weather: { available: boolean; reason: string } } }>(r).event.weather;
    expect(w.available).toBe(false);
    expect(w.reason).toMatch(/unavailable/i);
    expect(env.fetch.calls).toBe(2); // one retry
  });

  it('errors for unknown or invalid ids', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const r = await c.callTool({ name: 'get_event_details', arguments: { event_id: 99999 } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/NOT_FOUND/);
    for (const event_id of [0, -1, 1.5, '12']) {
      expect((await c.callTool({ name: 'get_event_details', arguments: { event_id } })).isError).toBe(true);
    }
    expect((await c.callTool({ name: 'get_event_details', arguments: {} })).isError).toBe(true);
  });
});

describe('register_for_event', () => {
  it('registers, is idempotent and decrements seats', async () => {
    const env = makeEnv();
    const student = env.principal('student');
    const c = await open(env, 'student');
    const ev = findEvent(
      env,
      (e) => e.registered < e.capacity && !env.deps.repos.isRegistered(e.id, student.userId),
    );
    const r1 = structured<{ status: string; seats_left: number }>(
      await c.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } }),
    );
    expect(r1.status).toBe('registered');
    expect(r1.seats_left).toBe(ev.capacity - ev.registered - 1);
    const r2 = await c.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } });
    expect(structured<{ status: string }>(r2).status).toBe('already_registered');
    expect(env.deps.repos.countRegistrations(ev.id)).toBe(ev.registered + 1);
  });

  it('enforces capacity (event full)', async () => {
    const env = makeEnv();
    const c = await open(env, 20); // a student not pre-registered for the full event
    const full = findEvent(env, (e) => e.registered >= e.capacity);
    const r = await c.callTool({ name: 'register_for_event', arguments: { event_id: full.id } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/CONFLICT: .*full/);
    expect(structured<{ error: { reason: string } }>(r).error.reason).toBe('EVENT_FULL');
  });

  it('rejects past events and unknown events', async () => {
    const env = makeEnv();
    const c = await open(env, 'student');
    const past = env.deps.repos.searchEvents({ to: NOW.toISOString(), limit: 1, offset: 0 }).rows[0]!;
    expect(text(await c.callTool({ name: 'register_for_event', arguments: { event_id: past.id } }))).toMatch(
      /closed|already registered/,
    );
    expect(text(await c.callTool({ name: 'register_for_event', arguments: { event_id: 424242 } }))).toMatch(
      /NOT_FOUND/,
    );
  });

  it('admins may register another user', async () => {
    const env = makeEnv();
    const c = await open(env, 'admin');
    const ev = findEvent(env, (e) => e.registered < e.capacity && !env.deps.repos.isRegistered(e.id, 23));
    const r = await c.callTool({ name: 'register_for_event', arguments: { event_id: ev.id, user_id: 23 } });
    expect(structured<{ status: string; user_id: number }>(r)).toMatchObject({
      status: 'registered',
      user_id: 23,
    });
  });
});

describe('cancel_registration', () => {
  it('cancels, frees the seat and is idempotent', async () => {
    const env = makeEnv();
    const student = env.principal('student');
    const c = await open(env, 'student');
    const ev = findEvent(
      env,
      (e) => e.registered < e.capacity && !env.deps.repos.isRegistered(e.id, student.userId),
    );
    await c.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } });
    const r1 = structured<{ status: string; seats_left: number }>(
      await c.callTool({ name: 'cancel_registration', arguments: { event_id: ev.id } }),
    );
    expect(r1).toMatchObject({ status: 'cancelled', seats_left: ev.capacity - ev.registered });
    expect(env.deps.repos.isRegistered(ev.id, student.userId)).toBe(false);
    const r2 = await c.callTool({ name: 'cancel_registration', arguments: { event_id: ev.id } });
    expect(structured<{ status: string }>(r2).status).toBe('not_registered');
    expect(env.deps.repos.countRegistrations(ev.id)).toBe(ev.registered);
  });

  it('students cannot cancel for someone else; admins can', async () => {
    const env = makeEnv();
    const ev = findEvent(
      env,
      (e) => env.deps.repos.isRegistered(e.id, 23) && e.starts_at > NOW.toISOString(),
    );
    const s = await open(env, 'student');
    const denied = await s.callTool({
      name: 'cancel_registration',
      arguments: { event_id: ev.id, user_id: 23 },
    });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toMatch(/FORBIDDEN/);
    const a = await open(env, 'admin');
    const ok = await a.callTool({ name: 'cancel_registration', arguments: { event_id: ev.id, user_id: 23 } });
    expect(structured<{ status: string; user_id: number }>(ok)).toMatchObject({
      status: 'cancelled',
      user_id: 23,
    });
  });

  it('is closed once the event has started, and errors for unknown events', async () => {
    const env = makeEnv();
    const past = env.deps.repos.searchEvents({ to: NOW.toISOString(), limit: 1, offset: 0 }).rows[0]!;
    const userId = 20;
    if (!env.deps.repos.isRegistered(past.id, userId))
      env.deps.repos.insertRegistration(past.id, userId, NOW.toISOString());
    const c = await open(env, userId);
    expect(text(await c.callTool({ name: 'cancel_registration', arguments: { event_id: past.id } }))).toMatch(
      /VALIDATION: .*closed/,
    );
    expect(text(await c.callTool({ name: 'cancel_registration', arguments: { event_id: 424242 } }))).toMatch(
      /NOT_FOUND/,
    );
  });
});

describe('get_event_details attendees (privacy)', () => {
  it('only admins and the event\u2019s own organizer see who registered', async () => {
    const env = makeEnv();
    const ev = findEvent(env, (e) => e.registered > 0);
    const owner = await open(env, ev.organizer_id);
    const other = env.deps.repos.listUsers().find((u) => u.role === 'organizer' && u.id !== ev.organizer_id)!;
    const otherOrganizer = await open(env, other.id);
    const admin = await open(env, 'admin');
    const student = await open(env, 'student');
    type D = { attendees?: Array<{ id: number; name: string }> };
    const get = async (c: Client) =>
      structured<D>(await c.callTool({ name: 'get_event_details', arguments: { event_id: ev.id } }));
    expect((await get(owner)).attendees).toHaveLength(ev.registered);
    expect((await get(admin)).attendees).toHaveLength(ev.registered);
    expect((await get(admin)).attendees![0]).toEqual({ id: expect.any(Number), name: expect.any(String) });
    expect((await get(otherOrganizer)).attendees).toBeUndefined();
    expect((await get(student)).attendees).toBeUndefined();
  });
});

describe('suggest_best_slot', () => {
  it('ranks outdoor slots away from rainy days', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    // Sports Ground (outdoor, id 7). Day+1 has 90% rain, day+2 has 0%.
    const r = await c.callTool({
      name: 'suggest_best_slot',
      arguments: {
        venue_id: 7,
        duration_minutes: 120,
        date_from: addDays(today, 1),
        date_to: addDays(today, 3),
      },
    });
    expect(r.isError).toBeFalsy();
    const s = structured<{
      weather_available: boolean;
      slots: Array<{ starts_at: string; score: number; rain_probability: number }>;
    }>(r);
    expect(s.weather_available).toBe(true);
    expect(s.slots.length).toBeGreaterThan(0);
    expect(localDate(s.slots[0]!.starts_at, TZ)).toBe(addDays(today, 2));
    expect(s.slots[0]!.rain_probability).toBe(0);
    expect(s.slots.every((x, i, a) => i === 0 || a[i - 1]!.score >= x.score)).toBe(true);
    // The 90%-rain day may still appear (only 3 days in the window) but must rank below every drier day.
    const rainy = s.slots.filter((x) => localDate(x.starts_at, TZ) === addDays(today, 1));
    const dry = s.slots.filter((x) => localDate(x.starts_at, TZ) !== addDays(today, 1));
    expect(rainy.every((r) => dry.every((d) => d.score > r.score))).toBe(true);
  });

  it('still suggests slots when the weather API fails', async () => {
    const env = makeEnv({ weather: 'http500' });
    const c = await open(env, 'organizer');
    const r = await c.callTool({
      name: 'suggest_best_slot',
      arguments: {
        venue_id: 6,
        duration_minutes: 60,
        date_from: addDays(today, 1),
        date_to: addDays(today, 2),
      },
    });
    expect(r.isError).toBeFalsy();
    const s = structured<{ weather_available: boolean; weather_note: string; slots: unknown[] }>(r);
    expect(s.weather_available).toBe(false);
    expect(s.weather_note).toMatch(/HTTP 500/);
    expect(s.slots.length).toBeGreaterThan(0);
  });

  it('never suggests a slot that overlaps an existing booking', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const r = await c.callTool({
      name: 'suggest_best_slot',
      arguments: {
        venue_id: 1,
        duration_minutes: 180,
        date_from: addDays(today, 1),
        date_to: addDays(today, 14),
        limit: 10,
      },
    });
    for (const s of structured<{ slots: Array<{ starts_at: string; ends_at: string }> }>(r).slots) {
      expect(env.deps.repos.findVenueConflicts(1, s.starts_at, s.ends_at)).toHaveLength(0);
    }
  });

  it('validates the window', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const bad = [
      { venue_id: 1, duration_minutes: 60, date_from: addDays(today, 5), date_to: addDays(today, 2) },
      { venue_id: 1, duration_minutes: 60, date_from: today, date_to: addDays(today, 30) },
      { venue_id: 1, duration_minutes: 10, date_from: today, date_to: today },
      { venue_id: 999, duration_minutes: 60, date_from: today, date_to: today },
      { venue_id: 1, duration_minutes: 60, date_from: addDays(today, -10), date_to: addDays(today, -5) },
    ];
    for (const args of bad)
      expect(
        (await c.callTool({ name: 'suggest_best_slot', arguments: args })).isError,
        JSON.stringify(args),
      ).toBe(true);
  });
});

describe('create_event', () => {
  // 20:00 on day+3 at the Library Conference Room (venue 5); the seed never books 20:00 there.
  const base = () => ({
    title: 'Drone Racing Meetup',
    description: 'FPV drone racing demo.',
    category: 'tech',
    venue_id: 5,
    starts_at: zonedToUtc(addDays(today, 3), 20 * 60, TZ),
    duration_minutes: 60,
    capacity: 30,
  });

  it('creates an event owned by the caller', async () => {
    const env = makeEnv();
    const organizer = env.principal('organizer');
    const c = await open(env, 'organizer');
    const args = base();
    // make sure the slot is free in the seed
    expect(
      env.deps.repos.findVenueConflicts(
        5,
        args.starts_at,
        new Date(Date.parse(args.starts_at) + 3600e3).toISOString(),
      ),
    ).toHaveLength(0);
    const r = await c.callTool({ name: 'create_event', arguments: args });
    expect(r.isError, text(r)).toBeFalsy();
    const ev = structured<{ event: { id: number; organizer: { id: number }; outdoor: boolean } }>(r).event;
    expect(ev.organizer.id).toBe(organizer.userId);
    expect(ev.outdoor).toBe(false);
  });

  it('detects venue conflicts and suggests alternatives', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const existing = findEvent(env, (e) => e.starts_at > addDays(today, 2));
    const r = await c.callTool({
      name: 'create_event',
      arguments: { ...base(), venue_id: existing.venue_id, starts_at: existing.starts_at, capacity: 10 },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/CONFLICT: .*already booked/);
    const err = structured<{
      error: {
        conflicts: Array<{ id: number }>;
        alternative_slots: unknown[];
        alternative_venues: unknown[];
      };
    }>(r).error;
    expect(err.conflicts.map((x) => x.id)).toContain(existing.id);
    expect(err.alternative_slots.length).toBeGreaterThan(0);
    expect(err.alternative_venues.length).toBeGreaterThan(0);
  });

  it('rejects past dates, over-capacity, bad hours, far future and invalid fields', async () => {
    const env = makeEnv();
    const c = await open(env, 'organizer');
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ starts_at: '2026-12-01T10:00:00+05:30' }, /past/],
      [{ capacity: 41 }, /exceeds/],
      [{ starts_at: zonedToUtc(addDays(today, 3), 5 * 60, TZ) }, /between/],
      [{ starts_at: zonedToUtc(addDays(today, 3), 22 * 60 + 30, TZ) }, /between/],
      [{ starts_at: '2026-02-30T10:00:00+05:30' }, /validation/i],
      [{ starts_at: zonedToUtc(addDays(today, 120), 20 * 60, TZ) }, /90 days/],
      [{ category: 'party' }, /validation/i],
      [{ title: 'ab' }, /validation/i],
      [{ title: 'x'.repeat(121) }, /validation/i],
      [{ starts_at: '2026-12-20 10:00' }, /validation/i],
      [{ duration_minutes: 1000 }, /validation/i],
      [{ capacity: 0 }, /validation/i],
      [{ organizer_id: 1 }, /validation/i],
      [{ venue_id: 12345 }, /NOT_FOUND/],
    ];
    for (const [patch, re] of cases) {
      const r = await c.callTool({ name: 'create_event', arguments: { ...base(), ...patch } });
      expect(r.isError, JSON.stringify(patch)).toBe(true);
      expect(text(r), JSON.stringify(patch)).toMatch(re);
    }
  });
});

describe('event_analytics', () => {
  it('includes a zero-filled 28-day registrations timeline in the campus time zone', async () => {
    const env = makeEnv();
    const c = await open(env, 'admin');
    const a = structured<{
      totals: { registrations: number };
      timeline: Array<{ date: string; registrations: number }>;
    }>(await c.callTool({ name: 'event_analytics', arguments: {} }));
    expect(a.timeline).toHaveLength(28);
    expect(a.timeline.at(-1)!.date).toBe(today);
    expect(a.timeline[0]!.date).toBe(addDays(today, -27));
    const inWindow = a.timeline.reduce((n, d) => n + d.registrations, 0);
    expect(inWindow).toBeGreaterThan(0);
    expect(inWindow).toBeLessThanOrEqual(a.totals.registrations);
    expect(new Set(a.timeline.map((d) => d.registrations)).size).toBeGreaterThan(3); // spread, not one spike
  });

  it('organizers see only their own events; admins see all', async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const o = structured<{
      scope: string;
      events: Array<{ id: number }>;
      totals: { events: number; fill_rate: number };
    }>(await (await open(env, 'organizer')).callTool({ name: 'event_analytics', arguments: {} }));
    const a = structured<{
      scope: string;
      totals: { events: number };
      top_categories: Array<{ category: string }>;
    }>(await (await open(env, 'admin')).callTool({ name: 'event_analytics', arguments: {} }));
    expect(o.scope).toBe('own');
    expect(a.scope).toBe('all');
    expect(o.totals.events).toBeGreaterThan(0);
    expect(a.totals.events).toBeGreaterThan(o.totals.events);
    expect(o.events.every((e) => env.deps.repos.getEvent(e.id)!.organizer_id === org.userId)).toBe(true);
    expect(a.top_categories.length).toBe(5);
    expect(o.totals.fill_rate).toBeGreaterThanOrEqual(0);
    expect(o.totals.fill_rate).toBeLessThanOrEqual(1);
  });

  it("forbids an organizer from reading another organizer's event", async () => {
    const env = makeEnv();
    const org = env.principal('organizer');
    const other = findEvent(env, (e) => e.organizer_id !== org.userId);
    const r = await (
      await open(env, 'organizer')
    ).callTool({ name: 'event_analytics', arguments: { event_id: other.id } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/FORBIDDEN/);
  });

  it('validates input', async () => {
    const env = makeEnv();
    const c = await open(env, 'admin');
    expect((await c.callTool({ name: 'event_analytics', arguments: { event_id: 999999 } })).isError).toBe(
      true,
    );
    expect(
      (await c.callTool({ name: 'event_analytics', arguments: { from: '2026-12-31', to: '2026-12-01' } }))
        .isError,
    ).toBe(true);
    expect((await c.callTool({ name: 'event_analytics', arguments: { foo: 1 } })).isError).toBe(true);
  });
});

describe('my_registrations', () => {
  const now = NOW.toISOString();
  const call = async (c: Client, args: Record<string, unknown> = {}) =>
    c.callTool({ name: 'my_registrations', arguments: args });
  type Mine = {
    scope: string;
    total: number;
    timezone: string;
    events: Array<{
      id: number;
      registered_by_me: boolean;
      starts_at: string;
      ends_at: string;
      seats_left: number;
    }>;
  };

  it("returns the caller's own upcoming registrations, soonest first, with seats left", async () => {
    const env = makeEnv();
    const a = await open(env, 4);
    const r = structured<Mine>(await call(a));
    const truth = env.deps.repos.registeredEvents(4, now).map((e) => e.id);
    expect(truth.length).toBeGreaterThan(0);
    expect(r.scope).toBe('mine');
    expect(r.total).toBe(truth.length);
    expect(r.events.map((e) => e.id)).toEqual(truth);
    expect(r.events.every((e) => e.registered_by_me && e.ends_at >= now)).toBe(true);
    expect(r.events.map((e) => e.starts_at)).toEqual([...r.events.map((e) => e.starts_at)].sort());
    expect(r.events[0]).toHaveProperty('seats_left');
    expect(r.timezone).toBe(TZ);
  });

  it("user A cannot see user B's registrations (the user comes from the API key)", async () => {
    const env = makeEnv();
    const repos = env.deps.repos;
    // An upcoming event only user 5 is registered for.
    const only5 = findEvent(
      env,
      (e) => e.starts_at > now && !repos.isRegistered(e.id, 4) && !repos.isRegistered(e.id, 5),
    );
    repos.insertRegistration(only5.id, 5, now);
    const a = await open(env, 4);
    const b = await open(env, 5);
    const ids = (r: unknown) => structured<Mine>(r).events.map((e) => e.id);
    expect(ids(await call(b))).toContain(only5.id);
    expect(ids(await call(a))).not.toContain(only5.id);
    // There is no parameter to ask for someone else's list.
    const forged = await call(a, { user_id: 5 });
    expect(forged.isError).toBe(true);
    expect(text(forged)).toMatch(/validation error|invalid/i);
    const tool = (await a.listTools()).tools.find((t) => t.name === 'my_registrations')!;
    expect(tool.inputSchema.properties ?? {}).toEqual({});
  });

  it('skips events that already ended, and says so when there are none', async () => {
    const env = makeEnv();
    const repos = env.deps.repos;
    repos.db.prepare('DELETE FROM registrations WHERE user_id = ?').run(6);
    const c = await open(env, 6);
    const empty = await call(c);
    expect(structured<Mine>(empty)).toMatchObject({ scope: 'mine', total: 0, events: [] });
    expect(text(empty)).toMatch(/no registrations yet/i);

    const past = repos.searchEvents({ to: now, limit: 50, offset: 0 }).rows.find((e) => e.ends_at < now)!;
    repos.insertRegistration(past.id, 6, now);
    expect(structured<Mine>(await call(c)).total).toBe(0); // registered, but over
  });

  it("is available to every role and always returns the caller's own list", async () => {
    const env = makeEnv();
    for (const role of ['student', 'organizer', 'admin'] as const) {
      const c = await open(env, role);
      const r = await call(c);
      expect(r.isError).not.toBe(true);
      expect(structured<Mine>(r).scope).toBe('mine');
    }
  });
});
