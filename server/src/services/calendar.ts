import { createHash, randomBytes } from 'node:crypto';
import type { AppDeps } from '../context.js';
import type { EventView } from '../db/types.js';

/**
 * Calendar export (iCalendar, RFC 5545). One event as a .ics download, or "all my events" as a file or as a
 * subscribable feed. A feed URL has to work without a login (calendar apps cannot sign in), so it carries a
 * secret token: 32 random bytes, shown once, stored only as a SHA-256 hash, revocable by rotating. The feed
 * contains only that user's own registrations. Text is escaped and long lines are folded as the standard asks.
 */
const esc = (s: string) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/[;,]/g, (m) => `\\${m}`);
const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Lines are limited to 75 octets; continuation lines start with one space. */
function fold(line: string): string {
  const bytes = Buffer.from(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = '';
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

export function buildIcs(deps: AppDeps, events: EventView[], calName = 'CampusPulse'): string {
  const now = stamp(deps.now().toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CampusPulse//Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(calName)}`,
  ];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:event-${e.id}@campuspulse`,
      `DTSTAMP:${now}`,
      `DTSTART:${stamp(e.starts_at)}`,
      `DTEND:${stamp(e.ends_at)}`,
      `SEQUENCE:${e.version}`,
      `SUMMARY:${esc(e.title)}`,
      `LOCATION:${esc(e.venue_name)}`,
      `DESCRIPTION:${esc(e.description || e.title)}`,
      `STATUS:${e.cancelled_at ? 'CANCELLED' : 'CONFIRMED'}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Creates (or replaces) the user's feed token. The plain token is returned once and never stored. */
export function rotateFeedToken(deps: AppDeps, userId: number): string {
  const token = randomBytes(32).toString('base64url');
  deps.repos.db
    .prepare(
      `INSERT INTO calendar_tokens (user_id, token_hash, created_at) VALUES (?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`,
    )
    .run(userId, hash(token), deps.now().toISOString());
  return token;
}

export function revokeFeedToken(deps: AppDeps, userId: number): void {
  deps.repos.db.prepare('DELETE FROM calendar_tokens WHERE user_id = ?').run(userId);
}

export const hasFeedToken = (deps: AppDeps, userId: number): boolean =>
  !!deps.repos.db.prepare('SELECT 1 FROM calendar_tokens WHERE user_id = ?').get(userId);

export function userForFeedToken(deps: AppDeps, token: string): number | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  const row = deps.repos.db
    .prepare('SELECT user_id FROM calendar_tokens WHERE token_hash = ?')
    .get(hash(token)) as { user_id: number } | undefined;
  return row?.user_id;
}

/** The user's registrations from a week ago onwards (cancelled ones stay in the feed, marked CANCELLED). */
export function myCalendarEvents(deps: AppDeps, userId: number): EventView[] {
  const since = new Date(deps.now().getTime() - 7 * 86_400_000).toISOString();
  return deps.repos.userRegistrations(userId).filter((e) => e.ends_at >= since);
}
