/**
 * The one email template used for every one-time code (verify email, reset password). Plain text and a
 * simple HTML version: the 6-digit code in large type, when it expires, and a line for people who did not
 * ask for it. Only digits and fixed strings go into the HTML, so nothing needs escaping beyond the title.
 */
export interface CodeEmailInput {
  code: string;
  /** What the code is for, e.g. "verify your email". */
  purpose: string;
  expiresAt: Date;
  timeZone: string;
  minutes: number;
}

export function renderCodeEmail(i: CodeEmailInput): { subject: string; text: string; html: string } {
  const until = new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: i.timeZone,
    timeZoneName: 'short',
  }).format(i.expiresAt);
  const subject = `${i.code} is your CampusPulse code`;
  const text = [
    `Use this code to ${i.purpose}:`,
    '',
    `    ${i.code}`,
    '',
    `It expires in ${i.minutes} minutes (at ${until}). Never share it with anyone.`,
    '',
    'If you did not sign up or ask for this, ignore this email. Nothing will change.',
  ].join('\n');
  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1c1c24">
<table role="presentation" width="100%" style="max-width:460px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<tr><td>
<p style="margin:0 0 4px;font-weight:700;color:#4a3ee0">CampusPulse</p>
<p style="margin:0 0 20px">Use this code to ${i.purpose}:</p>
<p style="margin:0 0 20px;font-size:38px;letter-spacing:10px;font-weight:700;font-family:ui-monospace,Menlo,monospace">${i.code}</p>
<p style="margin:0 0 12px;color:#555">It expires in ${i.minutes} minutes (at ${until}). Never share it with anyone.</p>
<p style="margin:0;color:#777;font-size:13px">If you did not sign up or ask for this, ignore this email. Nothing will change.</p>
</td></tr></table></body></html>`;
  return { subject, text, html };
}
