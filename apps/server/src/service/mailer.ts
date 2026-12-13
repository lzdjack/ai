// Outgoing mail (docs/06 §10.1): only one-time codes so far. Locally SMTP is mailpit (07 §4); a real
// mail server takes a login, a sender address it has verified, and an encrypted connection.
import nodemailer from 'nodemailer';

export interface Mailer {
  send(m: { to: string; subject: string; text: string }): Promise<void>;
}

export interface SmtpOptions {
  host: string;
  port: number;
  from: string;
  /** tls: encrypted from the start; starttls: upgraded before anything is sent, or not sent at all */
  security: 'tls' | 'starttls' | 'none';
  timeoutMs: number;
  login?: { user: string; password: string };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** What CC_SMTP_SECURITY means when it is left out: never in the clear, except on this machine. */
export const smtpSecurity = (host: string, port: number): SmtpOptions['security'] =>
  port === 465 ? 'tls' : LOOPBACK.has(host) ? 'none' : 'starttls';

export function smtpMailer(o: SmtpOptions): Mailer {
  const t = nodemailer.createTransport({
    host: o.host,
    port: o.port,
    secure: o.security === 'tls',
    requireTLS: o.security === 'starttls',
    ignoreTLS: o.security === 'none',
    ...(o.login ? { auth: { user: o.login.user, pass: o.login.password } } : {}),
    // someone is waiting for the code: nodemailer's own limits run to minutes
    connectionTimeout: o.timeoutMs,
    greetingTimeout: o.timeoutMs,
    socketTimeout: o.timeoutMs,
  });
  return {
    async send(m) {
      await t.sendMail({ from: o.from, ...m });
    },
  };
}
