// 调云匠的接口：一处发，一处认错。
import type { ApiError } from '@cloudcraft/core-protocol';

/** 云匠没接，或者这一次做不下去了：`code` 是「领域.原因」 */
export class CloudcraftError extends Error {
  override name = 'CloudcraftError';
  code: string;
  /** HTTP 状态；不是接口退回的为 0 */
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CALL_MS = 30_000;
const UPLOAD_MS = 300_000;

export interface Ask {
  method: string;
  key?: string | undefined;
  body?: unknown;
  /** body 是这种文件，不是 JSON */
  type?: string | undefined;
  /** 云匠的话用哪种语言写 */
  language?: string | undefined;
}

export const trimUrl = (url: string) => url.replace(/\/+$/, '');

export async function request<T>(url: string, o: Ask): Promise<T> {
  const raw = o.type !== undefined;
  const r = await fetch(url, {
    method: o.method,
    headers: {
      ...(o.key ? { authorization: `Bearer ${o.key}` } : {}),
      ...(o.language ? { 'accept-language': o.language } : {}),
      ...(o.body === undefined ? {} : { 'content-type': o.type ?? 'application/json' }),
    },
    ...(o.body === undefined ? {} : { body: raw ? (o.body as BodyInit) : JSON.stringify(o.body) }),
    // 接口不会转去别处；真转了就不跟，钥匙和说的话只给这一个地址
    redirect: 'error',
    signal: AbortSignal.timeout(raw ? UPLOAD_MS : CALL_MS),
  });
  if (r.ok) return (r.status === 204 ? undefined : await r.json()) as T;
  const e = (await r.json().catch(() => null)) as Partial<ApiError> | null;
  throw new CloudcraftError(e?.code ?? 'sdk.http', e?.message ?? `HTTP ${r.status}`, r.status);
}
