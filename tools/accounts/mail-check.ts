// pnpm mail:check <收件邮箱>：发信自检（docs/06 §10.1）。照 ~/.cloudcraft-dev/.env 的 CC_SMTP_* 真的发一封
// 测试邮件，发不出去时说清楚是哪一步不对。输出里不出现密码。
import { accountSettings, smtpOptions } from '@cloudcraft/server';
import { loadConfigOrExit } from '../dev/lib.ts';

const SECURITY = { tls: '一连上就加密', starttls: '先连上再加密', none: '不加密' };
/** what nodemailer calls the step that failed */
const REASON: Record<string, string> = {
  EAUTH: '账号或密码不对（检查 CC_SMTP_USER、CC_SMTP_PASSWORD；QQ、163 邮箱要填授权码）',
  ENOAUTH: '服务器要登录（填上 CC_SMTP_USER、CC_SMTP_PASSWORD）',
  EDNS: '找不到这个服务器地址（检查 CC_SMTP_HOST）',
  ECONNECTION: '连不上服务器（检查 CC_SMTP_HOST、CC_SMTP_PORT，以及本机网络或代理）',
  ESOCKET: '连不上服务器，或加密方式和端口对不上（465 用 tls，587 用 starttls）',
  ETIMEDOUT: '连接超时（检查端口有没有被网络或代理拦住）',
  ETLS: '服务器不支持加密连接（检查端口，或设 CC_SMTP_SECURITY）',
  EENVELOPE: '服务器不接受发件人或收件人（检查 CC_SMTP_FROM 的域名在发信服务里验证过没有）',
  EMESSAGE: '服务器拒收这封邮件（检查 CC_SMTP_FROM 的域名在发信服务里验证过没有）',
};

const to = process.argv[2];
if (!to?.includes('@')) {
  console.error('用法：pnpm mail:check <收件邮箱>');
  process.exit(1);
}
const c = loadConfigOrExit();
const o = smtpOptions(c);
console.log(`发信服务器  ${o.host}:${o.port}（${SECURITY[o.security]}）
账号        ${o.login?.user ?? '（没填，不登录）'}
发件人      ${o.from}`);
try {
  await accountSettings(c).mailer.send({
    to,
    subject: '云匠发信测试',
    text: '收到这封邮件，说明云匠的发信配置可以用了。',
  });
} catch (e) {
  const err = e as Error & { code?: string };
  const said = o.login ? err.message.split(o.login.password).join('***') : err.message;
  console.error(`✗ 没发出去：${REASON[err.code ?? ''] ?? '原因见下一行'}\n  ${said}`);
  process.exit(1);
}
console.log(
  o.port === c.CC_MAILPIT_SMTP_PORT && o.host === '127.0.0.1'
    ? `✓ 已发到本机测试邮箱，没有真的寄出去：http://127.0.0.1:${c.CC_MAILPIT_UI_PORT}`
    : `✓ 服务器已收下，去 ${to} 的收件箱看看（没有就翻垃圾箱）`,
);
