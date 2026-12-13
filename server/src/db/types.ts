export const ROLES = ['student', 'organizer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const CATEGORIES = ['tech', 'cultural', 'sports', 'workshop', 'placement'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface UserRow {
  id: number;
  name: string;
  email: string;
  role: Role;
  api_key_hash: string;
}

export interface VenueRow {
  id: number;
  name: string;
  indoor: 0 | 1;
  capacity: number;
  lat: number;
  lon: number;
}

export interface EventRow {
  id: number;
  title: string;
  description: string;
  category: Category;
  venue_id: number;
  starts_at: string;
  ends_at: string;
  capacity: number;
  organizer_id: number;
  outdoor: 0 | 1;
  /** Set when the event was cancelled (soft delete). */
  cancelled_at: string | null;
  /** Optimistic-locking counter: +1 on every edit. */
  version: number;
}

/** Event joined with its venue, organizer and live registration count. */
export interface EventView extends EventRow {
  venue_name: string;
  venue_lat: number;
  venue_lon: number;
  organizer_name: string;
  registered: number;
}
