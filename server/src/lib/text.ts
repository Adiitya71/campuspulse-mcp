/**
 * Sanitizes untrusted free text before storage: strips control characters
 * (keeping newlines and tabs), normalizes Unicode, collapses runs of blank lines and trims.
 * HTML is NOT stripped here; output escaping is the view's job (textContent only).
 */
export function sanitizeText(input: string): string {
  return input
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
