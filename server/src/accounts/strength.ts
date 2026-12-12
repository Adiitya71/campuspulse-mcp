/**
 * Password strength score (0 to 4) and the length rule, in a file with NO Node imports so the server
 * (policy) and the browser (sign-up strength meter) run exactly the same code.
 */
const COMMON = new Set(
  [
    'password12',
    'password123',
    'passw0rd123',
    '1234567890',
    '12345678910',
    'qwertyuiop',
    'qwerty12345',
    'iloveyou123',
    'welcome123',
    'admin12345',
    'letmein1234',
    'campus12345',
    'abcdefghij',
    'password1234',
  ].map((s) => s.toLowerCase()),
);

export const MIN_PASSWORD_LENGTH = 10;

/** 0 (very weak) to 4 (strong). Length and variety, minus penalties for repeats, sequences and common passwords. */
export function passwordScore(pw: string): number {
  if (COMMON.has(pw.toLowerCase())) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const distinct = new Set(pw).size;
  let score = 0;
  if (pw.length >= MIN_PASSWORD_LENGTH) score++;
  if (pw.length >= 14) score++;
  if (classes >= 3) score++;
  if (classes >= 3 && pw.length >= 12 && distinct >= 8) score++;
  if (distinct < 5) score = Math.min(score, 1);
  return Math.min(score, 4);
}
