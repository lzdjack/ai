// A test executor's side of the RunnerTransport (docs/06 §5.3a): its keys and secret, and control
// calls through the tunnel (one tunnel per call, opened with injectWS). A write-back is signed with
// the runner's attest key the way the executor does it.
import crypto from 'node:crypto';
import {
  RUNNER_TUNNEL_PATH,
  attestedBytes,
  type CompleteStepRequest,
  type RunnerRpc,
  type TunnelReply,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance } from 'fastify';

type WebSocket = Awaited<ReturnType<FastifyInstance['injectWS']>>;

/** attest private keys by the runner secret they were made with */
const attestKeys = new Map<string, crypto.KeyObject>();

const spki = (k: crypto.KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

/**
 * A new runner identity: `fields` go into the register request next to the enroll token; `execKey`
 * opens what is sealed to it.
 */
export function runnerKeys(role: 'bot_exec' | 'release_exec' = 'bot_exec') {
  const exec = crypto.generateKeyPairSync('x25519');
  const attest = crypto.generateKeyPairSync('ed25519');
  const secret = `cc_run_key_${crypto.randomBytes(16).toString('hex')}`;
  attestKeys.set(secret, attest.privateKey);
  return {
    secret,
    execKey: exec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    attestKey: attest.privateKey,
    execPublic: spki(exec.publicKey),
    fields: {
      ...(role === 'bot_exec'
        ? { bot_exec_public_key: spki(exec.publicKey) }
        : { release_exec_public_key: spki(exec.publicKey) }),
      attest_public_key: spki(attest.publicKey),
      secret_sha256: crypto.createHash('sha256').update(secret).digest('hex'),
    },
  };
}

/** The signature a runner sends with a write-back. */
export function attest(
  key: crypto.KeyObject,
  req: Omit<CompleteStepRequest, 'attestation'>,
): CompleteStepRequest {
  const digest = crypto.createHash('sha256').update(attestedBytes(req)).digest();
  return { ...req, attestation: { signature: crypto.sign(null, digest, key).toString('base64') } };
}

type Auth = string | { runnerId?: string; id?: string; secret: string };

const authOf = (a: Auth) => {
  if (typeof a !== 'string') return { runnerId: (a.runnerId ?? a.id)!, secret: a.secret };
  const m = /^Runner ([0-9a-f-]{36}):(\S+)$/.exec(a);
  return { runnerId: m?.[1] ?? crypto.randomUUID(), secret: m?.[2] ?? 'cc_run_key_none_given_xx' };
};

/** Opens a tunnel and says hello; resolves with the socket once welcomed, or the close code. */
export async function openTunnel(
  app: FastifyInstance,
  auth: Auth,
): Promise<{ ws: WebSocket; closed: Promise<number> } | { refused: number }> {
  const ws = await app.injectWS(RUNNER_TUNNEL_PATH);
  const closed = new Promise<number>((r) => ws.on('close', (code: number) => r(code)));
  const a = authOf(auth);
  const welcomed = new Promise<boolean>((r) => {
    ws.once('message', () => r(true));
    void closed.then(() => r(false));
  });
  ws.send(JSON.stringify({ op: 'hello', runner_id: a.runnerId, secret: a.secret }));
  return (await welcomed) ? { ws, closed } : { refused: await closed };
}

/**
 * One control call. A write-back without an attestation is signed with the runner's attest key.
 * Answers like an HTTP call did: the status and the result or the ApiError.
 */
export async function rpc(
  app: FastifyInstance,
  auth: Auth,
  method: RunnerRpc,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const a = authOf(auth);
  const key = attestKeys.get(a.secret);
  const sent =
    method === 'completeRoundStep' && key && !(body as { attestation?: unknown }).attestation
      ? attest(key, body as CompleteStepRequest)
      : body;
  const t = await openTunnel(app, a);
  if ('refused' in t)
    return { status: 401, body: { code: 'runner.unauthorized', closed: t.refused } };
  try {
    const reply = await new Promise<TunnelReply>((resolve, reject) => {
      t.ws.once('message', (d: Buffer) => resolve(JSON.parse(d.toString()) as TunnelReply));
      void t.closed.then((code) => reject(new Error(`tunnel closed ${code}`)));
      t.ws.send(JSON.stringify({ id: 1, method, body: sent }));
    });
    if ('error' in reply) {
      const { status, ...err } = reply.error;
      return { status, body: err };
    }
    return { status: 200, body: reply.result as Record<string, unknown> };
  } finally {
    t.ws.terminate();
  }
}

/** Remembers the attest key of a runner whose keys a test replaced (rotateKeys). */
export function rememberAttestKey(secret: string, key: crypto.KeyObject) {
  attestKeys.set(secret, key);
}
