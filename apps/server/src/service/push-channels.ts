// Pushes to a phone's lock screen (docs/06 §3.7 D10, §13.6 item 4: `PushChannelAdapter`). One adapter
// per channel a device can name (devices.push_channel); a channel without its address configured is
// not there, and its devices get nothing. Locally both addresses point at the push stand-in in sim/.
import crypto from 'node:crypto';
import type { PhonePush, PushChannel } from '@cloudcraft/core-protocol';

/** gone: the token is not valid any more (the app was removed); the device's token is cleared */
export type PushResult = 'ok' | 'gone' | 'failed';

export interface PushChannelAdapter {
  channel: PushChannel;
  send(token: string, p: PhonePush): Promise<PushResult>;
}

export interface PushSettings {
  /** APNs' address (https://api.push.apple.com in production) and the app's bundle id */
  apnsUrl?: string;
  apnsTopic: string;
  /** Apple's push key the provider tokens are signed with; the stand-in takes none */
  apnsKey?: ApnsKey;
  /** FCM's HTTP v1 address up to the project (https://fcm.googleapis.com/v1/projects/<id>) */
  fcmUrl?: string;
  /** an OAuth access token for FCM; the stand-in takes none */
  fcmAuth?: string;
  timeoutMs: number;
}

/** Apple's push key (the .p8 from the developer account), its key id and the team id */
export interface ApnsKey {
  keyId: string;
  teamId: string;
  privateKey: crypto.KeyObject;
}

/** Apple turns a provider token down after an hour and wants it renewed no more than every 20 minutes. */
const APNS_TOKEN_MS = 50 * 60_000;

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** An APNs provider token: an ES256 JWT of the key id, the team id and when it was made. */
export function apnsToken(k: ApnsKey, now = Date.now()): string {
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: k.keyId }));
  const claims = b64url(JSON.stringify({ iss: k.teamId, iat: Math.floor(now / 1000) }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), {
    key: k.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${head}.${claims}.${b64url(sig)}`;
}

/** One token reused until it is due, or until Apple calls it expired or invalid (`reset`). */
export function apnsTokens(k: ApnsKey, clock: () => number = Date.now) {
  let token: { value: string; at: number } | null = null;
  return {
    get(): string {
      const now = clock();
      if (!token || now - token.at >= APNS_TOKEN_MS) token = { value: apnsToken(k, now), at: now };
      return token.value;
    },
    reset() {
      token = null;
    },
  };
}

const result = (status: number): PushResult =>
  status >= 200 && status < 300 ? 'ok' : status === 410 || status === 404 ? 'gone' : 'failed';

async function send(url: string, headers: Record<string, string>, body: unknown, ms: number) {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
  } catch {
    return null;
  }
}

async function post(url: string, headers: Record<string, string>, body: unknown, ms: number) {
  const r = await send(url, headers, body, ms);
  return r ? result(r.status) : 'failed';
}

/**
 * APNs' request (`POST /3/device/<token>`), the ticket in the payload next to `aps`. A 403 is Apple
 * refusing the provider token (expired, revoked, the clock off): the next push signs a new one.
 */
function apns(s: PushSettings, base: string): PushChannelAdapter {
  const tokens = s.apnsKey ? apnsTokens(s.apnsKey) : null;
  return {
    channel: 'apns',
    async send(token, p) {
      const r = await send(
        `${base.replace(/\/$/, '')}/3/device/${encodeURIComponent(token)}`,
        {
          'apns-topic': s.apnsTopic,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-collapse-id': p.notification_id,
          ...(tokens ? { authorization: `bearer ${tokens.get()}` } : {}),
        },
        {
          aps: {
            alert: { title: p.title, body: p.body },
            sound: 'default',
            ...(p.critical ? { 'interruption-level': 'time-sensitive' } : {}),
          },
          cc: {
            ref_type: p.ref_type,
            ref_id: p.ref_id,
            kind: p.kind,
            workspace_id: p.workspace_id,
          },
        },
        s.timeoutMs,
      );
      if (r?.status === 403) tokens?.reset();
      return r ? result(r.status) : 'failed';
    },
  };
}

/** FCM HTTP v1 (`POST …/messages:send`); data values are strings there. */
function fcm(s: PushSettings, base: string): PushChannelAdapter {
  return {
    channel: 'fcm',
    send: (token, p) =>
      post(
        `${base.replace(/\/$/, '')}/messages:send`,
        s.fcmAuth ? { authorization: `Bearer ${s.fcmAuth}` } : {},
        {
          message: {
            token,
            notification: { title: p.title, body: p.body },
            data: {
              ref_type: p.ref_type ?? '',
              ref_id: p.ref_id ?? '',
              kind: p.kind ?? '',
              workspace_id: p.workspace_id,
            },
            android: { priority: p.critical ? 'HIGH' : 'NORMAL' },
          },
        },
        s.timeoutMs,
      ),
  };
}

/** The channels this instance can push over. */
export function pushChannels(s: PushSettings): Map<PushChannel, PushChannelAdapter> {
  const out = new Map<PushChannel, PushChannelAdapter>();
  if (s.apnsUrl) out.set('apns', apns(s, s.apnsUrl));
  if (s.fcmUrl) out.set('fcm', fcm(s, s.fcmUrl));
  return out;
}
