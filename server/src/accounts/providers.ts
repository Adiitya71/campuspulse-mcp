import nodemailer from 'nodemailer';
import type { AuthConfig } from '../config.js';
import { logger } from '../lib/logger.js';

/**
 * Delivery adapters for one-time codes. `EmailProvider` and `SmsProvider` are small interfaces, so the
 * business code never knows which one is active. The `console` adapters are for development only: they
 * print the message to the terminal under a loud "DEV ONLY" banner; in production they print only who the
 * message was for, never its body, so a code can never end up in a log.
 * `smtp` uses nodemailer (Mailpit locally, any SMTP relay in production); `twilio` calls Twilio's REST
 * API with plain fetch (no SDK). Real providers never log message bodies.
 */
export interface Message {
  to: string;
  subject: string;
  text: string;
  /** Optional HTML alternative (the text part is always sent too). */
  html?: string;
}
export interface EmailProvider {
  readonly name: string;
  send(m: Message): Promise<void>;
}
export interface SmsProvider {
  readonly name: string;
  send(m: { to: string; text: string }): Promise<void>;
}

const banner = (kind: string, to: string, text: string, showBody: boolean) =>
  process.stderr.write(
    showBody
      ? `\n⚠  [DEV ONLY – ${kind} provider "console"] to ${to}\n${text}\n\n`
      : `[${kind} provider "console"] message to ${to} not delivered (body hidden)\n`,
  );

export class ConsoleEmail implements EmailProvider {
  readonly name = 'console';
  constructor(private readonly dev: boolean) {}
  send(m: Message): Promise<void> {
    if (process.env.LOG_SILENT !== '1') banner('email', m.to, `${m.subject}\n${m.text}`, this.dev);
    return Promise.resolve();
  }
}
export class ConsoleSms implements SmsProvider {
  readonly name = 'console';
  constructor(private readonly dev: boolean) {}
  send(m: { to: string; text: string }): Promise<void> {
    if (process.env.LOG_SILENT !== '1') banner('sms', m.to, m.text, this.dev);
    return Promise.resolve();
  }
}

export class SmtpEmail implements EmailProvider {
  readonly name = 'smtp';
  private readonly transport;
  constructor(private readonly cfg: AuthConfig['email']) {
    const { host, port, user, pass, secure } = cfg.smtp;
    this.transport = nodemailer.createTransport({
      host,
      port,
      secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });
  }
  async send(m: Message): Promise<void> {
    await this.transport.sendMail({
      from: this.cfg.from,
      to: m.to,
      subject: m.subject,
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
    });
  }
}

export class TwilioSms implements SmsProvider {
  readonly name = 'twilio';
  constructor(private readonly cfg: AuthConfig['sms']) {}
  async send(m: { to: string; text: string }): Promise<void> {
    const { sid, token, from } = this.cfg;
    if (!sid || !token || !from) throw new Error('Twilio is not configured');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: m.to, From: from, Body: m.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Twilio responded ${res.status}`);
  }
}

export function createProviders(auth: AuthConfig): { email: EmailProvider; sms: SmsProvider } {
  if (auth.production && (auth.email.provider === 'console' || auth.sms.provider === 'console'))
    logger.warn('console OTP provider selected in production: codes will not be delivered');
  return {
    email: auth.email.provider === 'smtp' ? new SmtpEmail(auth.email) : new ConsoleEmail(auth.devMode),
    sms: auth.sms.provider === 'twilio' ? new TwilioSms(auth.sms) : new ConsoleSms(auth.devMode),
  };
}

/** One line for the startup log: which email provider is active and where to see the mail. */
export function describeEmail(auth: AuthConfig): string {
  if (auth.email.provider === 'console')
    return 'Email: console (DEV ONLY): codes are printed in this terminal';
  const { host, port } = auth.email.smtp;
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host) && port === 1025;
  return local ? `Email: smtp (Mailpit) inbox at http://${host}:8025` : `Email: smtp (${host}:${port})`;
}
