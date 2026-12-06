// Pushes to a phone's lock screen (docs/06 §3.7 D10, §13.6 item 4: `PushChannelAdapter`). One adapter
// per channel a device can name (devices.push_channel); a channel without its address configured is
// not there, and its devices get nothing. Locally both addresses point at the push stand-in in sim/.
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
  /** a provider token (JWT) for APNs; the stand-in takes none */
  apnsAuth?: string;
  /** FCM's HTTP v1 address up to the project (https://fcm.googleapis.com/v1/projects/<id>) */
  fcmUrl?: string;
  /** an OAuth access token for FCM; the stand-in takes none */
  fcmAuth?: string;
  timeoutMs: number;
}

const result = (status: number): PushResult =>
  status >= 200 && status < 300 ? 'ok' : status === 410 || status === 404 ? 'gone' : 'failed';

async function post(url: string, headers: Record<string, string>, body: unknown, ms: number) {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    return result(r.status);
  } catch {
    return 'failed' as const;
  }
}

/** APNs' request (`POST /3/device/<token>`), the ticket in the payload next to `aps`. */
function apns(s: PushSettings, base: string): PushChannelAdapter {
  return {
    channel: 'apns',
    send: (token, p) =>
      post(
        `${base.replace(/\/$/, '')}/3/device/${encodeURIComponent(token)}`,
        {
          'apns-topic': s.apnsTopic,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-collapse-id': p.notification_id,
          ...(s.apnsAuth ? { authorization: `bearer ${s.apnsAuth}` } : {}),
        },
        {
          aps: {
            alert: { title: p.title, body: p.body },
            sound: 'default',
            ...(p.critical ? { 'interruption-level': 'time-sensitive' } : {}),
          },
          cc: { ticket_id: p.ticket_id, kind: p.kind, workspace_id: p.workspace_id },
        },
        s.timeoutMs,
      ),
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
              ticket_id: p.ticket_id ?? '',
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
