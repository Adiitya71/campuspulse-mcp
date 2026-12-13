import { describe, expect, it } from 'vitest';
import { API_KEY_PREFIX, generateApiKey, hashApiKey, hashesEqual } from '../../server/src/auth/apiKeys.js';
import {
  canReadResource,
  canUsePrompt,
  canUseTool,
  POLICY,
  toolsForRole,
} from '../../server/src/auth/policy.js';
import { resolveApiKey } from '../../server/src/auth/principal.js';
import { redact } from '../../server/src/lib/audit.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  toToolError,
  ValidationError,
} from '../../server/src/lib/errors.js';
import { sanitizeText } from '../../server/src/lib/text.js';
import { addDays, localDate, zonedToUtc } from '../../server/src/lib/time.js';
import { IsoDate, IsoDateTime, isCalendarDate } from '../../server/src/tools/schemas.js';
import { registerUserForEvent } from '../../server/src/tools/registerForEvent.js';
import { findEvent, makeEnv } from '../helpers.js';

describe('policy table', () => {
  it('students get only the discovery/registration tools', () => {
    expect(toolsForRole('student')).toEqual([
      'search_events',
      'get_event_details',
      'register_for_event',
      'cancel_registration',
      'my_registrations',
      'join_waitlist',
      'leave_waitlist',
    ]);
    expect(canUseTool('student', 'create_event')).toBe(false);
    expect(canUseTool('organizer', 'create_event')).toBe(true);
    expect(toolsForRole('admin')).toEqual(Object.keys(POLICY.tools));
  });
  it('audit resource and plan_event prompt are restricted', () => {
    expect(canReadResource('student', 'audit_recent')).toBe(false);
    expect(canReadResource('organizer', 'audit_recent')).toBe(false);
    expect(canReadResource('admin', 'audit_recent')).toBe(true);
    expect(canUsePrompt('student', 'plan_event')).toBe(false);
    expect(canUsePrompt('student', 'weekly_digest')).toBe(true);
  });
});

describe('API keys', () => {
  it('generates prefixed high-entropy keys and stable hashes', () => {
    const k = generateApiKey();
    expect(k.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(k.length).toBeGreaterThan(40);
    expect(generateApiKey()).not.toBe(k);
    expect(hashApiKey(k)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashesEqual(hashApiKey(k), hashApiKey(k))).toBe(true);
    expect(hashesEqual(hashApiKey(k), hashApiKey(k + 'x'))).toBe(false);
    expect(hashesEqual('abcd', '')).toBe(false);
  });
  it('resolves seeded keys and rejects anything else', () => {
    const env = makeEnv();
    const student = env.keys.find((k) => k.role === 'student')!;
    expect(resolveApiKey(env.deps.repos, student.api_key)).toEqual({
      userId: student.id,
      name: student.name,
      role: 'student',
    });
    for (const bad of [undefined, '', 'nope', API_KEY_PREFIX + 'x', student.api_key + 'x', 'x'.repeat(300)]) {
      expect(resolveApiKey(env.deps.repos, bad)).toBeUndefined();
    }
  });
  it('the database stores only hashes', () => {
    const env = makeEnv();
    const rows = env.deps.repos.listUsers();
    for (const k of env.keys) expect(JSON.stringify(rows)).not.toContain(k.api_key);
  });
});

describe('schemas', () => {
  it('validates calendar dates and date-times', () => {
    expect(isCalendarDate('2026-12-31')).toBe(true);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(IsoDate.safeParse('2026-12-20').success).toBe(true);
    expect(IsoDate.safeParse('20-12-2026').success).toBe(false);
    expect(IsoDateTime.safeParse('2026-12-20T15:00:00+05:30').success).toBe(true);
    expect(IsoDateTime.safeParse('2026-12-20T15:00:00Z').success).toBe(true);
    expect(IsoDateTime.safeParse('2026-12-20T15:00:00').success).toBe(false); // no offset
    expect(IsoDateTime.safeParse('2026-13-20T15:00:00Z').success).toBe(false);
  });
});

describe('errors', () => {
  it('maps app errors to safe tool results', () => {
    const r = toToolError(new ConflictError('Full', { reason: 'EVENT_FULL' }), 'req-1');
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toBe('CONFLICT: Full');
    expect(r.structuredContent).toEqual({
      error: { code: 'CONFLICT', message: 'Full', requestId: 'req-1', reason: 'EVENT_FULL' },
    });
  });
  it('never leaks unexpected error details', () => {
    process.env.LOG_SILENT = '1';
    const r = toToolError(new Error('SQLITE_ERROR: no such table: secret_stuff'), 'req-2');
    const t = JSON.stringify(r);
    expect(t).not.toContain('SQLITE');
    expect(t).not.toContain('secret_stuff');
    expect(t).toContain('req-2');
    expect(new ForbiddenError()).toBeInstanceOf(AppError);
    expect(new ValidationError('x').code).toBe('VALIDATION');
  });
});

describe('sanitizeText / redact', () => {
  it('strips control and bidi characters but keeps content', () => {
    expect(sanitizeText('  Hi\u0000 there‮!\n\n\n\nBye  ')).toBe('Hi there!\n\nBye');
    expect(sanitizeText("Robert'); DROP TABLE events;--")).toBe("Robert'); DROP TABLE events;--");
  });
  it('redacts secret-looking fields in audit args', () => {
    expect(redact({ event_id: 1, api_key: 'cp_live_x', nested: { Authorization: 'Bearer y' } })).toEqual({
      event_id: 1,
      api_key: '[REDACTED]',
      nested: { Authorization: '[REDACTED]' },
    });
  });
});

describe('time helpers', () => {
  it('converts campus local time to UTC (IST = UTC+5:30)', () => {
    expect(zonedToUtc('2026-12-20', 10 * 60, 'Asia/Kolkata')).toBe('2026-12-20T04:30:00.000Z');
    expect(localDate('2026-12-20T20:00:00.000Z', 'Asia/Kolkata')).toBe('2026-12-21');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('registration logic', () => {
  it('capacity and duplicates hold when 23 users race for 5 seats', () => {
    const env = makeEnv();
    const seed = findEvent(env, () => true);
    const id = env.deps.repos.insertEvent({
      title: 'Tiny workshop',
      description: '',
      category: 'workshop',
      venue_id: 5,
      starts_at: '2026-12-30T10:00:00.000Z',
      ends_at: '2026-12-30T11:00:00.000Z',
      capacity: 5,
      organizer_id: seed.organizer_id,
      outdoor: 0,
    });
    const ev = { id, capacity: 5 };
    const outcomes = env.keys.map((k) => {
      try {
        return registerUserForEvent(env.deps, ev.id, k.id).status;
      } catch (e) {
        return (e as AppError).code;
      }
    });
    expect(outcomes.filter((o) => o === 'registered')).toHaveLength(5);
    expect(outcomes.filter((o) => o === 'CONFLICT')).toHaveLength(env.keys.length - 5);
    const after = env.deps.repos.countRegistrations(ev.id);
    expect(after).toBeLessThanOrEqual(ev.capacity);
    // second round: nobody can be added twice
    for (const k of env.keys) {
      try {
        registerUserForEvent(env.deps, ev.id, k.id);
      } catch {
        /* full */
      }
    }
    expect(env.deps.repos.countRegistrations(ev.id)).toBe(after);
  });
});
