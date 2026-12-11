import { describe, expect, it } from 'vitest';
import { fuzzy } from '../../host/src/bridge/fuzzy.js';

const labels = [
  'Show tech events this week',
  'Tell me about event #13',
  'Register me for the garba night',
  'Show registration analytics',
  'get_event_details',
  'search_events',
  'register_for_event',
  'cancel_registration',
  'suggest_best_slot',
  'Dark theme',
];
const matching = (q: string) => labels.filter((l) => fuzzy(q, l));

describe('command palette matching is strict', () => {
  it('"garba" matches only the garba prompt, not labels that merely contain g..a..r..b..a in order', () => {
    expect(matching('garba')).toEqual(['Register me for the garba night']);
  });

  it('highlights the contiguous match', () => {
    const m = fuzzy('garba', 'Register me for the garba night')!;
    expect(m.hits).toEqual([20, 21, 22, 23, 24]);
  });

  it('substrings, several words and initials still work', () => {
    expect(matching('analytics')).toEqual(['Show registration analytics']);
    expect(matching('tech week')).toEqual(['Show tech events this week']);
    expect(matching('sbs')).toEqual(['suggest_best_slot']);
    expect(matching('dark')).toEqual(['Dark theme']);
  });

  it('a word start outranks the middle of a word', () => {
    const start = fuzzy('reg', 'Register me')!.score;
    const middle = fuzzy('reg', 'Deregister me')!.score;
    expect(start).toBeGreaterThan(middle);
  });

  it('returns null when a word is missing and an empty query matches everything', () => {
    expect(fuzzy('garba zzz', 'Register me for the garba night')).toBeNull();
    expect(fuzzy('', 'anything')).toEqual({ score: 0, hits: [] });
  });
});
