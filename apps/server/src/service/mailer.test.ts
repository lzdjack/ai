import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { smtpMailer, smtpSecurity } from './mailer.ts';

/** A mail server that takes logins but offers no encryption, and keeps every line it was sent. */
async function plainServer() {
  const lines: string[] = [];
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (d) => {
      for (const line of d.toString().split('\r\n').filter(Boolean)) {
        lines.push(line);
        if (/^EHLO/.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH/.test(line)) socket.write('535 5.7.8 bad login\r\n');
        else if (/^QUIT/.test(line)) socket.end('221 bye\r\n');
        else socket.write('502 not supported\r\n');
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { lines, server, port: (server.address() as AddressInfo).port };
}

describe('发信', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());
  const mail = { to: 'a@example.test', subject: 's', text: 't' };

  it('没写加密方式时只有本机不加密', () => {
    expect(smtpSecurity('smtp.example.com', 465)).toBe('tls');
    expect(smtpSecurity('smtp.example.com', 587)).toBe('starttls');
    expect(smtpSecurity('smtp.example.com', 25)).toBe('starttls');
    expect(smtpSecurity('127.0.0.1', 1025)).toBe('none');
  });

  it('服务器不支持加密时不发，账号密码不会明文出去', async () => {
    const s = await plainServer();
    close = () => s.server.close();
    const base = { host: '127.0.0.1', port: s.port, from: 'b@example.test', timeoutMs: 2000 };
    const login = { user: 'bot', password: 'secret' };
    await expect(smtpMailer({ ...base, security: 'starttls', login }).send(mail)).rejects.toThrow();
    expect(s.lines.some((l) => l.startsWith('AUTH'))).toBe(false);
    // the same login is used once encryption is switched off on purpose
    await expect(smtpMailer({ ...base, security: 'none', login }).send(mail)).rejects.toMatchObject(
      { code: 'EAUTH' },
    );
    expect(s.lines.some((l) => l.startsWith('AUTH'))).toBe(true);
  });
});
