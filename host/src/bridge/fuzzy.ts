/**
 * Command-palette matching. Deliberately strict: every space-separated word of the query must be
 *   1. a substring of the text (word starts score higher), or
 *   2. the initials of consecutive words, for 2+ letters ("sbs" -> suggest_best_slot).
 * A loose "letters in order" subsequence is NOT enough: it made "garba" match any long label that merely
 * contains g, a, r, b, a somewhere in that order.
 */
export interface Match {
  score: number;
  /** Indices in the text to highlight. */
  hits: number[];
}

const isBoundary = (t: string, i: number): boolean => i === 0 || /[\s_/#:-]/.test(t[i - 1]!);

function token(tok: string, t: string): Match | null {
  // 1. substring: the best occurrence (a word start beats the middle of a word)
  let best: Match | null = null;
  for (let at = t.indexOf(tok); at >= 0; at = t.indexOf(tok, at + 1)) {
    const score = tok.length * 3 + (isBoundary(t, at) ? 8 : 0) - at * 0.02;
    if (!best || score > best.score) best = { score, hits: [...Array(tok.length).keys()].map((k) => at + k) };
  }
  if (best) return best;
  // 2. initials of consecutive words
  if (tok.length < 2) return null;
  const starts = [...t].map((_, i) => i).filter((i) => isBoundary(t, i) && /[a-z0-9]/.test(t[i]!));
  for (let s = 0; s + tok.length <= starts.length; s++) {
    const run = starts.slice(s, s + tok.length);
    if (run.every((at, k) => t[at] === tok[k])) return { score: tok.length * 2 + 4, hits: run };
  }
  return null;
}

export function fuzzy(query: string, text: string): Match | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, hits: [] };
  const t = text.toLowerCase();
  let score = 0;
  const hits = new Set<number>();
  for (const w of words) {
    const m = token(w, t);
    if (!m) return null;
    score += m.score;
    m.hits.forEach((h) => hits.add(h));
  }
  return { score: score - t.length * 0.01, hits: [...hits].sort((a, b) => a - b) };
}
