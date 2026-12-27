// What a server's log says, before anyone reads it (docs/06 §16.23.1 第 20、21 条): passwords, tokens and
// cookies, numbers that are a person's, and the fields the project names are masked. Done where the log is
// read and again on the server, so masking twice leaves what masking once left.
import { maskSecrets, SECRET_MASK } from './secret-mask.ts';

/** names whose value is a secret wherever it is written; a header's value is the rest of its line */
const HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie'];
const SECRETS = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'api_key',
  'api-key',
  'apikey',
  'access_key',
  'access-key',
  'accesskey',
  'access_token',
  'refresh_token',
  'client_secret',
  'private_key',
];

/** colours and control characters: they would cut a name from its value, and a database takes no NUL */
// eslint-disable-next-line no-control-regex -- terminal colour codes are control characters
const COLOUR = new RegExp('\\u001b\\[[0-9;?]*[ -/]*[@-~]', 'g');
// eslint-disable-next-line no-control-regex -- control characters are what it takes out
const CONTROL = new RegExp('[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]', 'g');

/** half a character, as a cut leaves it */
const HALF = /\p{Cs}/gu;

const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g;
/** a line that is nothing but encoded data, as the lines inside a private key are */
const ENCODED = /^[ \t]*[A-Za-z0-9+/=]{60,}[ \t]*$/gm;
// Lines of a log may be long, and whoever uses the service writes some of them. What follows starts at the
// first character it can (the lookbehinds) or reaches so far and no further, so its time grows with the text.
const JWT = /(?:(?<![\w-])eyJ[\w-]{5,}|eyJ[\w-]{5,2000})\.[\w-]{5,}\.[\w-]*/g;
const BEARER = /\b((?:Bearer|Basic)\s+)[\w.~+/=-]{8,}/gi;
const URL_USER = /(?<![a-z0-9+.-])([a-z0-9+.-]+:\/\/)[^/\s"'<>]+@/gi;
const EMAIL = /(?<![\w.%+-])([\w.%+-])[\w.%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const PHONE = /(^|\D)((?:86[- ]?)?1[3-9]\d)[- ]?\d{4}[- ]?(\d{4})(?!\d)/g;
const ID_CARD = /(^|\D)(\d{17}[\dXx])(?![\dA-Za-z])/g;

/** GB 11643: the last character of an identity card's number is made of the 17 before it */
function idCard(n: string): boolean {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = w.reduce((s, x, i) => s + x * Number(n[i]), 0);
  return '10X98765432'[sum % 11] === n[17]!.toUpperCase();
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

/** Where the bracket opened at `i` closes, what is inside quotes aside; the end when it never does. */
function closing(text: string, i: number): number {
  let depth = 0;
  let quote = '';
  for (let k = i; k < text.length; k++) {
    const c = text[k]!;
    if (c === '\\') k++;
    else if (quote) quote = c === quote ? '' : quote;
    else if (c === '"') quote = c;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return k + 1;
  }
  return text.length;
}

/** The value written at `i`: what to put in its place, and where it ends. */
function valueAt(text: string, i: number, restOfLine: boolean): { out: string; end: number } {
  // "…", '…', or \"…\" inside a string that is JSON itself
  const q = /^(\\*)(["'])/.exec(text.slice(i, i + 20));
  if (q) {
    const open = q[0];
    for (let k = i + open.length; k < text.length; k++) {
      if (text.startsWith(open, k)) return { out: open + SECRET_MASK + open, end: k + open.length };
      if (text[k] === '\\') k += Math.max(1, q[1]!.length * 2 - 1);
      else if (text[k] === '\n') return { out: open + SECRET_MASK, end: k };
    }
    return { out: open + SECRET_MASK, end: text.length };
  }
  if (text[i] === '[' || text[i] === '{') return { out: SECRET_MASK, end: closing(text, i) };
  const rest = restOfLine
    ? /^[^\r\n]*/.exec(text.slice(i))![0]
    : // a number written in groups is one value
      /^[^\s,;&|<>(){}[\]"']+(?: \d[\d*-]*(?![\w:.]))*/.exec(text.slice(i, i + 4000))?.[0];
  if (!rest) return { out: '', end: i };
  return { out: SECRET_MASK, end: i + rest.length };
}

/** `k=v`, `k: v` and `"k": "v"` of these names, whatever case they are written in. */
function maskNames(text: string, names: readonly string[], restOfLine: boolean): string {
  const list = [...names].sort((a, b) => b.length - a.length).map(escaped);
  const key = new RegExp(
    `(^|[^\\w-])(?:${list.join('|')})(?:\\\\*["'])?[ \\t]*(?:=>|[=:\\uFF1A])[ \\t]*`,
    'gi',
  );
  let out = '';
  let from = 0;
  for (let m; (m = key.exec(text));) {
    const at = m.index + m[0].length;
    const v = valueAt(text, at, restOfLine);
    out += text.slice(from, at) + v.out;
    from = v.end;
    key.lastIndex = Math.max(v.end, at);
  }
  return out + text.slice(from);
}

/** `fields`: more names whose values are masked (LogSettings.mask_fields). */
export function maskLog(text: string, fields: readonly string[]): string {
  let t = text
    .replace(HALF, '')
    .replace(COLOUR, '')
    .replace(CONTROL, '')
    .replace(PRIVATE_KEY, SECRET_MASK)
    .replace(ENCODED, SECRET_MASK);
  t = maskNames(t, HEADERS, true);
  t = maskNames(t, [...SECRETS, ...fields], false);
  t = t
    .replace(JWT, SECRET_MASK)
    .replace(BEARER, `$1${SECRET_MASK}`)
    .replace(URL_USER, `$1${SECRET_MASK}@`)
    .replace(EMAIL, '$1***@$2')
    .replace(ID_CARD, (m, b: string, n: string) => (idCard(n) ? b + SECRET_MASK : m))
    .replace(PHONE, '$1$2****$3');
  return maskSecrets(t).text;
}

/** A record longer than this is cut (第 12 条). */
export const LOG_ENTRY_CHARS = 4000;

/** Cut to `LOG_ENTRY_CHARS`, `keep` — what it was found with — left in. */
export function cutLog(text: string, keep = ''): string {
  if (text.length <= LOG_ENTRY_CHARS) return text;
  const at = keep ? text.indexOf(keep) + keep.length : 0;
  if (at < LOG_ENTRY_CHARS) return `${text.slice(0, LOG_ENTRY_CHARS - 1)}…`.replace(HALF, '');
  // its head says when and what, the rest is what stands around the words
  const head = text.slice(0, 400);
  const from = Math.max(400, at - 1000);
  return `${head}…${text.slice(from, from + LOG_ENTRY_CHARS - 402)}…`.replace(HALF, '');
}

/** One record found with `query`, masked; null when only what is masked of it matched. */
export function maskedHit(text: string, query: string, fields: readonly string[]): string | null {
  const out = maskLog(text, fields);
  return out.includes(query) ? out : null;
}
