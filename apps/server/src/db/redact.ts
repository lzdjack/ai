// 进记录之前把密文遮掉（docs/06 §2.11）：密钥、密码这类的项，和网址里带的密码、令牌。
export const SECRET_KEY =
  /password|secret|token|api_?key|hash|credential|private_?key|ciphertext|wrapped_?dek/i;
// a password inside a URL (https://user:pass@host) or a token in its query (06 §2.11 item 2)
const URL_USERINFO = /(\/\/)[^/@\s:]+:[^/@\s]+@/g;
const URL_TOKEN = /([?&](?:access_token|private_token|token|api_key|key)=)[^&#\s]+/gi;

export function redact(value: unknown): unknown {
  if (typeof value === 'string')
    return value.replace(URL_USERINFO, '$1[redacted]@').replace(URL_TOKEN, '$1[redacted]');
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(v)]),
    );
  }
  return value;
}
