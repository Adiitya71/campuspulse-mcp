import type { Db } from '../db/connection.js';

/**
 * Runtime settings the admin can change without a restart (Settings page): how strictly phone numbers are
 * verified, whether new sign-ups are accepted, and a banner shown to everyone during maintenance. They live
 * in the `settings` table as key/value text; unknown keys are never stored.
 */
export interface Settings {
  phone_verification: 'off' | 'optional' | 'required';
  registration_open: boolean;
  maintenance_banner: string;
}

export const DEFAULT_SETTINGS: Settings = {
  phone_verification: 'optional',
  registration_open: true,
  maintenance_banner: '',
};

export class SettingsStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  get(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const m = new Map(rows.map((r) => [r.key, r.value]));
    const pv = m.get('phone_verification');
    return {
      phone_verification:
        pv === 'off' || pv === 'required' || pv === 'optional' ? pv : DEFAULT_SETTINGS.phone_verification,
      registration_open: m.has('registration_open') ? m.get('registration_open') === '1' : true,
      maintenance_banner: m.get('maintenance_banner') ?? '',
    };
  }

  update(patch: Partial<Settings>): Settings {
    const put = this.db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    const ts = this.now().toISOString();
    this.db.transaction(() => {
      if (patch.phone_verification !== undefined) put.run('phone_verification', patch.phone_verification, ts);
      if (patch.registration_open !== undefined)
        put.run('registration_open', patch.registration_open ? '1' : '0', ts);
      if (patch.maintenance_banner !== undefined) put.run('maintenance_banner', patch.maintenance_banner, ts);
    })();
    return this.get();
  }
}
