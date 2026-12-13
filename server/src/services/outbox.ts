import type { Db } from '../db/connection.js';
import { logger } from '../lib/logger.js';

/**
 * Persistent outbox for email and SMS. `enqueue` only writes a row (fast, and part of the caller's
 * transaction when there is one). `flush` sends every due row; a failure is recorded and retried later with
 * exponential back-off (30 s, 1 m, 2 m ... capped at 1 h), and after MAX_ATTEMPTS the row is marked `dead`
 * so it can be inspected instead of retried forever. Because the queue is a table, queued messages survive
 * a restart. `send` is injected, so tests can make delivery fail on purpose.
 */
export const MAX_ATTEMPTS = 6;
export type Sender = (m: {
  channel: 'email' | 'sms';
  userId: number | null;
  subject: string;
  body: string;
}) => Promise<void>;

export interface OutboxRow {
  id: number;
  channel: 'email' | 'sms';
  user_id: number | null;
  subject: string;
  body: string;
  status: 'pending' | 'sent' | 'dead';
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
}

export const backoffMs = (attempt: number) => Math.min(30_000 * 2 ** (attempt - 1), 3_600_000);

export class OutboxQueue {
  private flushing = false;
  constructor(
    private readonly db: Db,
    private send: Sender,
    private readonly now: () => Date,
  ) {}

  setSender(s: Sender): void {
    this.send = s;
  }

  enqueue(m: { channel: 'email' | 'sms'; userId: number | null; subject?: string; body: string }): number {
    const at = this.now().toISOString();
    return Number(
      this.db
        .prepare(
          `INSERT INTO outbox (channel, user_id, subject, body, next_attempt_at, created_at) VALUES (?,?,?,?,?,?)`,
        )
        .run(m.channel, m.userId, (m.subject ?? '').slice(0, 200), m.body.slice(0, 4000), at, at)
        .lastInsertRowid,
    );
  }

  /** Sends everything that is due. Never throws; returns how many were sent / still waiting / gave up. */
  async flush(): Promise<{ sent: number; failed: number; dead: number }> {
    const out = { sent: 0, failed: 0, dead: 0 };
    if (this.flushing) return out;
    this.flushing = true;
    try {
      const due = this.db
        .prepare(
          `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 50`,
        )
        .all(this.now().toISOString()) as OutboxRow[];
      for (const row of due) {
        try {
          await this.send({
            channel: row.channel,
            userId: row.user_id,
            subject: row.subject,
            body: row.body,
          });
          this.db
            .prepare(
              `UPDATE outbox SET status='sent', attempts=attempts+1, sent_at=?, last_error=NULL WHERE id=?`,
            )
            .run(this.now().toISOString(), row.id);
          out.sent++;
        } catch (e) {
          const attempts = row.attempts + 1;
          const dead = attempts >= MAX_ATTEMPTS;
          this.db
            .prepare(`UPDATE outbox SET status=?, attempts=?, next_attempt_at=?, last_error=? WHERE id=?`)
            .run(
              dead ? 'dead' : 'pending',
              attempts,
              new Date(this.now().getTime() + backoffMs(attempts)).toISOString(),
              String((e as Error).message ?? e).slice(0, 300),
              row.id,
            );
          if (dead) {
            out.dead++;
            logger.error('outbox message gave up', { id: row.id, channel: row.channel });
          } else out.failed++;
        }
      }
    } finally {
      this.flushing = false;
    }
    return out;
  }

  stats(): { pending: number; sent: number; dead: number } {
    const rows = this.db.prepare('SELECT status, COUNT(*) n FROM outbox GROUP BY status').all() as Array<{
      status: string;
      n: number;
    }>;
    const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
    return { pending: get('pending'), sent: get('sent'), dead: get('dead') };
  }
}
