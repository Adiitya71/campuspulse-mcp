import { generateApiKey, hashApiKey } from '../auth/apiKeys.js';
import { addDays, localDate, zonedToUtc } from '../lib/time.js';
import { overlaps } from '../services/scheduling.js';
import type { Repos } from './repos.js';
import type { Category, Role } from './types.js';

export interface SeededKey {
  id: number;
  name: string;
  email: string;
  role: Role;
  api_key: string;
}

/** Small deterministic PRNG (mulberry32) so seeds are reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VENUES = [
  { name: 'Main Auditorium', indoor: 1, capacity: 800, dLat: 0.0004, dLon: -0.0003 },
  { name: 'Seminar Hall A', indoor: 1, capacity: 120, dLat: 0.0006, dLon: 0.0002 },
  { name: 'Seminar Hall B', indoor: 1, capacity: 100, dLat: 0.0007, dLon: 0.0004 },
  { name: 'Computer Lab 3', indoor: 1, capacity: 60, dLat: -0.0002, dLon: 0.0005 },
  { name: 'Library Conference Room', indoor: 1, capacity: 40, dLat: -0.0004, dLon: -0.0001 },
  { name: 'Central Lawn', indoor: 0, capacity: 500, dLat: 0.0001, dLon: 0.0001 },
  { name: 'Sports Ground', indoor: 0, capacity: 1000, dLat: -0.0012, dLon: 0.0009 },
  { name: 'Open Air Theatre', indoor: 0, capacity: 400, dLat: 0.0009, dLon: -0.0008 },
] as const;

const STUDENTS = [
  'Aarav Shah',
  'Diya Patil',
  'Vihaan Joshi',
  'Isha Nair',
  'Arjun Mehta',
  'Saanvi Kulkarni',
  'Kabir Singh',
  'Myra Gupta',
  'Reyansh Rao',
  'Anika Pillai',
  'Aditya Sawant',
  'Tara Menon',
  'Ishaan Chavan',
  'Kiara Das',
  'Vivaan Reddy',
  'Navya Bhat',
  'Atharv Jadhav',
  'Riya Fernandes',
  'Krish Malhotra',
  'Zara Qureshi',
];

/** [title, description, category, preferred venue names, duration minutes, capacity] */
type Tpl = [string, string, Category, string[], number, number];
const TEMPLATES: Tpl[] = [
  [
    'Intro to Rust Workshop',
    'Hands-on session on ownership, borrowing and building a CLI tool in Rust.',
    'workshop',
    ['Computer Lab 3'],
    180,
    55,
  ],
  [
    'HackNight 24h Kickoff',
    'Opening ceremony and team formation for the campus hackathon.',
    'tech',
    ['Main Auditorium'],
    120,
    400,
  ],
  [
    'Cloud Careers Talk',
    'Alumni from cloud companies talk about SRE and platform engineering roles.',
    'placement',
    ['Seminar Hall A'],
    90,
    110,
  ],
  [
    'Inter-College Football Final',
    'Final match of the inter-college football league. Bring your college colours!',
    'sports',
    ['Sports Ground'],
    150,
    900,
  ],
  [
    'Garba Night',
    'Traditional dance night with live dhol. Ethnic wear encouraged.',
    'cultural',
    ['Central Lawn', 'Open Air Theatre'],
    180,
    450,
  ],
  [
    'Resume Clinic',
    'Placement cell reviews your resume one-to-one. Bring a printed copy.',
    'placement',
    ['Library Conference Room'],
    120,
    35,
  ],
  [
    'Machine Learning Study Jam',
    'Guided study session on gradient boosting and model evaluation.',
    'workshop',
    ['Computer Lab 3', 'Seminar Hall B'],
    150,
    50,
  ],
  [
    'Open Mic Evening',
    'Poetry, stand-up and acoustic music. Sign up at the venue.',
    'cultural',
    ['Open Air Theatre'],
    120,
    300,
  ],
  [
    'Cricket Tournament: League Day',
    'Box-cricket league matches between departments.',
    'sports',
    ['Sports Ground'],
    240,
    600,
  ],
  [
    'Web Security 101',
    'OWASP Top 10 with live demos of XSS and SQL injection in a lab environment.',
    'tech',
    ['Seminar Hall A', 'Seminar Hall B'],
    120,
    100,
  ],
  [
    'Photography Walk',
    'Golden-hour photo walk around the campus lawns with the Photo Club.',
    'cultural',
    ['Central Lawn'],
    120,
    60,
  ],
  [
    'Mock Interview Day',
    'Technical mock interviews with industry volunteers.',
    'placement',
    ['Seminar Hall B', 'Seminar Hall A'],
    240,
    80,
  ],
  [
    'Yoga at Sunrise',
    'Morning yoga session for all levels. Mats provided.',
    'sports',
    ['Central Lawn'],
    60,
    120,
  ],
  [
    'Robotics Club Demo Day',
    'Line-followers, robotic arms and a drone show.',
    'tech',
    ['Main Auditorium', 'Open Air Theatre'],
    150,
    350,
  ],
  [
    'Figma for Beginners',
    'Design your first mobile app screen in Figma.',
    'workshop',
    ['Computer Lab 3'],
    120,
    45,
  ],
  [
    'Classical Music Recital',
    'Hindustani vocal recital by the music society.',
    'cultural',
    ['Main Auditorium'],
    120,
    500,
  ],
  [
    'Basketball 3x3 Cup',
    'Fast 3x3 basketball games, register as a team of three.',
    'sports',
    ['Sports Ground'],
    180,
    200,
  ],
  [
    'Product Management Panel',
    'PMs from startups discuss how they broke into product roles.',
    'placement',
    ['Seminar Hall A'],
    90,
    115,
  ],
  [
    'Git and GitHub Bootcamp',
    'Branches, pull requests and resolving merge conflicts.',
    'workshop',
    ['Computer Lab 3'],
    150,
    55,
  ],
  [
    'Street Play Festival',
    'Nukkad natak performances on social themes by drama clubs.',
    'cultural',
    ['Open Air Theatre', 'Central Lawn'],
    150,
    350,
  ],
  [
    'AI Ethics Debate',
    'Oxford-style debate: should AI-generated work be allowed in exams?',
    'tech',
    ['Seminar Hall B'],
    90,
    95,
  ],
];

/**
 * Populates an empty database: 8 venues, 1 admin, 2 organizers, 20 students,
 * 46 events (4 in the past week, 42 over the next 30 days) and registrations.
 * Returns the plain API keys (the DB stores only their SHA-256 hashes).
 */
export function seedDatabase(
  repos: Repos,
  opts: { now: Date; lat: number; lon: number; timezone: string; seed?: number },
): SeededKey[] {
  const rand = rng(opts.seed ?? 42);
  const keys: SeededKey[] = [];

  return repos.db.transaction(() => {
    const addUser = (name: string, role: Role) => {
      const api_key = generateApiKey();
      const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@campus.example.edu`;
      const id = repos.insertUser({ name, email, role, apiKeyHash: hashApiKey(api_key) });
      keys.push({ id, name, email, role, api_key });
      return id;
    };
    addUser('Dr. Meera Kulkarni', 'admin');
    const organizers = [addUser('Rohan Deshmukh', 'organizer'), addUser('Ananya Iyer', 'organizer')];
    const students = STUDENTS.map((n) => addUser(n, 'student'));

    const venueIds = new Map<string, number>();
    for (const v of VENUES) {
      venueIds.set(
        v.name,
        repos.insertVenue({
          name: v.name,
          indoor: v.indoor,
          capacity: v.capacity,
          lat: opts.lat + v.dLat,
          lon: opts.lon + v.dLon,
        }),
      );
    }

    const booked: Array<{ venue: number; starts_at: string; ends_at: string }> = [];
    const today = localDate(opts.now, opts.timezone);
    const startMinutes = [9 * 60, 10 * 60 + 30, 14 * 60, 16 * 60, 17 * 60 + 30];
    const eventIds: Array<{ id: number; capacity: number; past: boolean }> = [];

    const plan = (dayOffset: number, tpl: Tpl, idx: number) => {
      const [title, description, category, venueNames, duration, capacity] = tpl;
      for (let attempt = 0; attempt < 20; attempt++) {
        const day = addDays(today, dayOffset + Math.floor(attempt / startMinutes.length));
        const venueName = venueNames[attempt % venueNames.length]!;
        const venue = venueIds.get(venueName)!;
        const startMin =
          tpl[0] === 'Yoga at Sunrise' ? 6 * 60 + 30 : startMinutes[(idx + attempt) % startMinutes.length]!;
        const starts_at = zonedToUtc(day, startMin, opts.timezone);
        const ends_at = new Date(Date.parse(starts_at) + duration * 60_000).toISOString();
        if (booked.some((b) => b.venue === venue && overlaps(b, { starts_at, ends_at }))) continue;
        booked.push({ venue, starts_at, ends_at });
        const v = VENUES.find((x) => x.name === venueName)!;
        const id = repos.insertEvent({
          title,
          description,
          category,
          venue_id: venue,
          starts_at,
          ends_at,
          capacity: Math.min(capacity, v.capacity),
          organizer_id: category === 'cultural' || category === 'sports' ? organizers[1]! : organizers[0]!,
          outdoor: v.indoor ? 0 : 1,
        });
        eventIds.push({ id, capacity: Math.min(capacity, v.capacity), past: dayOffset < 0 });
        return;
      }
    };

    // 4 past events (last week) so analytics has history.
    [-6, -4, -3, -1].forEach((d, i) => plan(d, TEMPLATES[i * 3]!, i));
    // 42 upcoming events over the next 30 days: each template twice, spread out.
    for (let i = 0; i < 42; i++) {
      const tpl = TEMPLATES[i % TEMPLATES.length]!;
      const dayOffset = 1 + ((i * 7 + Math.floor(rand() * 5)) % 30);
      plan(dayOffset, i >= TEMPLATES.length ? ([`${tpl[0]} (Session 2)`, ...tpl.slice(1)] as Tpl) : tpl, i);
    }

    // A small event that is exactly full, to demonstrate the "event full" state.
    const fullDay = addDays(today, 2);
    const fullStart = zonedToUtc(fullDay, 18 * 60, opts.timezone);
    const fullId = repos.insertEvent({
      title: 'Chess Blitz Night',
      description: 'Five-minute blitz games. Limited boards, so seats are limited.',
      category: 'sports',
      venue_id: venueIds.get('Library Conference Room')!,
      starts_at: fullStart,
      ends_at: new Date(Date.parse(fullStart) + 120 * 60_000).toISOString(),
      capacity: 12,
      organizer_id: organizers[1]!,
      outdoor: 0,
    });
    // Registration dates spread over the past 3 weeks, derived from the ids (no rand() calls, so the
    // random registration pattern below is unchanged); used by the analytics timeline.
    const DAY = 86_400_000;
    const createdAt = (eventId: number, userId: number) =>
      new Date(
        opts.now.getTime() -
          ((eventId * 31 + userId * 17) % 21) * DAY -
          ((eventId + userId) % 12) * 3_600_000,
      ).toISOString();
    students.slice(0, 12).forEach((s) => repos.insertRegistration(fullId, s, createdAt(fullId, s)));

    // Random registrations with varied fill rates (students 13-20 keep free slots for demos).
    for (const ev of eventIds) {
      const share = rand() * 0.9;
      for (const s of students) {
        if (rand() < share && repos.countRegistrations(ev.id) < ev.capacity) {
          repos.insertRegistration(ev.id, s, createdAt(ev.id, s));
        }
      }
    }
    return keys;
  })();
}
