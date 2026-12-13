import type { Db } from './connection.js';
import type { Category, EventRow, EventView, Role, UserRow, VenueRow } from './types.js';

/** Base SELECT for EventView; every query appends parameterized clauses only. */
const EVENT_VIEW_SQL = `
  SELECT e.*, v.name AS venue_name, v.lat AS venue_lat, v.lon AS venue_lon,
         u.name AS organizer_name,
         (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id) AS registered
  FROM events e
  JOIN venues v ON v.id = e.venue_id
  JOIN users  u ON u.id = e.organizer_id`;

export interface EventSearch {
  text?: string | undefined;
  category?: Category | undefined;
  from?: string | undefined;
  to?: string | undefined;
  venueId?: number | undefined;
  organizerId?: number | undefined;
  /** Cancelled events are hidden unless asked for. */
  includeCancelled?: boolean | undefined;
  /** Only cancelled events (admin filter). */
  onlyCancelled?: boolean | undefined;
  order?:
    { col: 'starts_at' | 'title' | 'registered' | 'capacity' | 'category'; dir: 'asc' | 'desc' } | undefined;
  limit: number;
  offset: number;
}

const ORDER_COLS = new Set(['starts_at', 'title', 'registered', 'capacity', 'category']);
/** ORDER BY text from a whitelisted column and direction (never from raw input). */
function orderSql(o: EventSearch['order']): string {
  if (!o || !ORDER_COLS.has(o.col)) return 'e.starts_at';
  return `${o.col === 'registered' ? 'registered' : 'e.' + o.col} ${o.dir === 'desc' ? 'DESC' : 'ASC'}`;
}

/** Escapes LIKE wildcards so user text is matched literally. */
const likePattern = (s: string) => `%${s.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

function buildEventWhere(q: Omit<EventSearch, 'limit' | 'offset'>): { sql: string; params: unknown[] } {
  const clauses: string[] = q.onlyCancelled
    ? ['e.cancelled_at IS NOT NULL']
    : q.includeCancelled
      ? []
      : ['e.cancelled_at IS NULL'];
  const params: unknown[] = [];
  if (q.text) {
    clauses.push(`(e.title LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')`);
    params.push(likePattern(q.text), likePattern(q.text));
  }
  if (q.category) {
    clauses.push('e.category = ?');
    params.push(q.category);
  }
  if (q.from) {
    clauses.push('e.ends_at >= ?');
    params.push(q.from);
  }
  if (q.to) {
    clauses.push('e.starts_at <= ?');
    params.push(q.to);
  }
  if (q.venueId !== undefined) {
    clauses.push('e.venue_id = ?');
    params.push(q.venueId);
  }
  if (q.organizerId !== undefined) {
    clauses.push('e.organizer_id = ?');
    params.push(q.organizerId);
  }
  return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

/** Data-access layer. All SQL is parameterized; no string interpolation of user input. */
export class Repos {
  constructor(readonly db: Db) {}

  // ---- users ----
  listUsers(): UserRow[] {
    return this.db.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[];
  }
  getUser(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }
  insertUser(u: { name: string; email: string; role: Role; apiKeyHash: string }): number {
    const r = this.db
      .prepare('INSERT INTO users (name, email, role, api_key_hash) VALUES (?, ?, ?, ?)')
      .run(u.name, u.email, u.role, u.apiKeyHash);
    return Number(r.lastInsertRowid);
  }

  // ---- venues ----
  listVenues(): VenueRow[] {
    return this.db.prepare('SELECT * FROM venues ORDER BY id').all() as VenueRow[];
  }
  getVenue(id: number): VenueRow | undefined {
    return this.db.prepare('SELECT * FROM venues WHERE id = ?').get(id) as VenueRow | undefined;
  }
  insertVenue(v: Omit<VenueRow, 'id'>): number {
    const r = this.db
      .prepare('INSERT INTO venues (name, indoor, capacity, lat, lon) VALUES (?, ?, ?, ?, ?)')
      .run(v.name, v.indoor, v.capacity, v.lat, v.lon);
    return Number(r.lastInsertRowid);
  }

  // ---- events ----
  getEvent(id: number): EventView | undefined {
    return this.db.prepare(`${EVENT_VIEW_SQL} WHERE e.id = ?`).get(id) as EventView | undefined;
  }
  searchEvents(q: EventSearch): { rows: EventView[]; total: number } {
    const where = buildEventWhere(q);
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM events e${where.sql}`).get(...where.params) as { n: number }
    ).n;
    const rows = this.db
      .prepare(`${EVENT_VIEW_SQL}${where.sql} ORDER BY ${orderSql(q.order)}, e.id LIMIT ? OFFSET ?`)
      .all(...where.params, q.limit, q.offset) as EventView[];
    return { rows, total };
  }
  /** Upcoming (not yet ended) events a user is registered for, soonest first. */
  registeredEvents(userId: number, fromIso: string): EventView[] {
    return this.db
      .prepare(
        `${EVENT_VIEW_SQL} WHERE e.id IN (SELECT event_id FROM registrations WHERE user_id = ?) AND e.ends_at >= ? AND e.cancelled_at IS NULL ORDER BY e.starts_at, e.id`,
      )
      .all(userId, fromIso) as EventView[];
  }
  /** Every event a user is registered for (past, upcoming and cancelled), soonest first. */
  userRegistrations(userId: number): EventView[] {
    return this.db
      .prepare(
        `${EVENT_VIEW_SQL} WHERE e.id IN (SELECT event_id FROM registrations WHERE user_id = ?) ORDER BY e.starts_at, e.id`,
      )
      .all(userId) as EventView[];
  }
  /** Events at a venue that overlap the half-open interval [startsAt, endsAt). */
  findVenueConflicts(venueId: number, startsAt: string, endsAt: string): EventRow[] {
    return this.db
      .prepare(
        'SELECT * FROM events WHERE venue_id = ? AND starts_at < ? AND ends_at > ? AND cancelled_at IS NULL ORDER BY starts_at',
      )
      .all(venueId, endsAt, startsAt) as EventRow[];
  }
  /** All events at a venue overlapping a window (used to compute free slots). */
  eventsAtVenueBetween(venueId: number, from: string, to: string): EventRow[] {
    return this.findVenueConflicts(venueId, from, to);
  }
  insertEvent(e: Omit<EventRow, 'id' | 'cancelled_at' | 'version'>): number {
    const r = this.db
      .prepare(
        `INSERT INTO events (title, description, category, venue_id, starts_at, ends_at, capacity, organizer_id, outdoor)
         VALUES (@title, @description, @category, @venue_id, @starts_at, @ends_at, @capacity, @organizer_id, @outdoor)`,
      )
      .run(e);
    return Number(r.lastInsertRowid);
  }

  // ---- registrations ----
  countRegistrations(eventId: number): number {
    return (
      this.db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(eventId) as {
        n: number;
      }
    ).n;
  }
  isRegistered(eventId: number, userId: number): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM registrations WHERE event_id = ? AND user_id = ?')
      .get(eventId, userId);
  }
  deleteRegistration(eventId: number, userId: number): void {
    this.db.prepare('DELETE FROM registrations WHERE event_id = ? AND user_id = ?').run(eventId, userId);
  }
  /** Registered users of one event (id + name only), in registration order. */
  attendees(eventId: number): Array<{ id: number; name: string }> {
    return this.db
      .prepare(
        'SELECT u.id, u.name FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.created_at, r.id',
      )
      .all(eventId) as Array<{ id: number; name: string }>;
  }
  /** Registration timestamps for a set of events (analytics timeline). */
  registrationTimes(eventIds: number[]): string[] {
    if (!eventIds.length) return [];
    const rows = this.db
      .prepare(
        `SELECT created_at FROM registrations WHERE event_id IN (${eventIds.map(() => '?').join(',')}) ORDER BY created_at`,
      )
      .all(...eventIds) as Array<{ created_at: string }>;
    return rows.map((r) => r.created_at);
  }
  insertRegistration(eventId: number, userId: number, createdAt: string): void {
    this.db
      .prepare('INSERT INTO registrations (event_id, user_id, created_at) VALUES (?, ?, ?)')
      .run(eventId, userId, createdAt);
  }

  // ---- analytics ----
  analytics(filter: {
    organizerId?: number | undefined;
    eventId?: number | undefined;
    from?: string;
    to?: string;
  }) {
    const where = buildEventWhere({
      organizerId: filter.organizerId,
      from: filter.from,
      to: filter.to,
    });
    let sql = where.sql;
    const params = [...where.params];
    if (filter.eventId !== undefined) {
      sql += sql ? ' AND e.id = ?' : ' WHERE e.id = ?';
      params.push(filter.eventId);
    }
    return this.db
      .prepare(`${EVENT_VIEW_SQL}${sql} ORDER BY e.starts_at, e.id`)
      .all(...params) as EventView[];
  }

  // ---- audit ----
  insertAudit(a: {
    ts: string;
    userId: number | null;
    tool: string;
    argsJson: string;
    outcome: string;
    requestId: string;
  }) {
    this.db
      .prepare(
        'INSERT INTO audit_log (ts, user_id, tool, args_json, outcome, request_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(a.ts, a.userId, a.tool, a.argsJson, a.outcome, a.requestId);
  }
  recentAudit(limit: number) {
    return this.db
      .prepare(
        `SELECT a.id, a.ts, a.user_id, u.name AS user_name, a.tool, a.args_json, a.outcome, a.request_id
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      ts: string;
      user_id: number | null;
      user_name: string | null;
      tool: string;
      args_json: string;
      outcome: string;
      request_id: string;
    }>;
  }
}
