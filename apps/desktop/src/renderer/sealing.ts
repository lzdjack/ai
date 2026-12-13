// 数据加密 (docs/06 §2.10 end-to-end tier, M3r): with it on, an account or token typed on this computer
// is sealed here, before it is sent: to the workspace key (only the workspace's executors open it), or
// a person's own account to the executors that use it. With it off, it goes as typed and the platform
// keeps it. The workspace key is asked for each time: replacing it makes an old one refused.
import {
  SEALED,
  SEALED_HINT,
  SEALED_RUNNERS,
  sealTo,
  sealedId,
  type CredentialEnvelope,
  type ReleaseRunnerKeyList,
  type WorkspaceKey,
} from '@cloudcraft/core-protocol';
import { checkedKeys } from '@cloudcraft/workbench-ui';
import { call } from './api.ts';

const keyOf = (ws: string) =>
  call<WorkspaceKey>('GET', `/v1/workspaces/${ws}/encryption/key`).then((k) => k.key);

/** the last 4 characters shown as •••• 91d0, as the platform would make them */
const hintOf = (value: Record<string, unknown>) => {
  const first = String(Object.values(value)[0] ?? '');
  return first.length >= 8 ? first.slice(-4) : '';
};

const filled = (value: Record<string, unknown>) =>
  Object.values(value).some((v) => v !== undefined && v !== null && v !== '');

/** `value` sealed to the workspace key; null while 数据加密 is off */
export async function sealedEnvelope(
  ws: string,
  purpose: string,
  value: Record<string, unknown>,
): Promise<CredentialEnvelope | null> {
  const key = await keyOf(ws);
  return key ? sealTo(key.public_key, sealedId(ws, purpose), value) : null;
}

/** a connector's credential: sealed whole while 数据加密 is on, else as typed */
export async function sealedCredential(
  ws: string,
  purpose: string,
  value: Record<string, unknown> | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (!value || !filled(value)) return value;
  const env = await sealedEnvelope(ws, purpose, value);
  return env ? { [SEALED]: env, [SEALED_HINT]: hintOf(value) } : value;
}

/**
 * A person's own account for a connector (个人执行账号): while 数据加密 is on, sealed to each executor
 * that uses it, so neither the platform nor the holders can open it.
 */
export async function sealedPersonal(
  ws: string,
  connectorId: string,
  value: Record<string, unknown>,
  /** the executors compared in 设置 → 我的账号; left out: those compared on this computer before */
  keyIds?: string[],
): Promise<Record<string, unknown>> {
  if (!(await keyOf(ws))) return value;
  const { items: all } = await call<ReleaseRunnerKeyList>(
    'GET',
    `/v1/workspaces/${ws}/encryption/release-runners?connector_id=${connectorId}`,
  );
  const compared = new Set(keyIds ?? checkedKeys());
  const items = all.filter((r) => compared.has(r.key_id));
  // none: sent as typed, and the platform says why it can't be kept (encryption.account_runner)
  if (!items.length) return value;
  const id = sealedId(ws, `personal:${connectorId}`);
  return {
    [SEALED_RUNNERS]: await Promise.all(
      items.map(async (r) => ({
        key_id: r.key_id,
        envelope: await sealTo(r.public_key, id, value),
      })),
    ),
    [SEALED_HINT]: hintOf(value),
  };
}

/** a plugin's settings: each secret field filled in sealed (`{ value }`) while 数据加密 is on */
export async function sealedSettings<B extends { values: Record<string, unknown> }>(
  ws: string,
  moduleId: string,
  body: B,
  secretKeys: () => Promise<string[]>,
): Promise<B> {
  const key = await keyOf(ws);
  if (!key) return body;
  const secrets = new Set(await secretKeys());
  const values: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body.values))
    values[k] =
      secrets.has(k) && typeof v === 'string' && v !== ''
        ? {
            [SEALED]: await sealTo(key.public_key, sealedId(ws, `setting:${moduleId}:${k}`), {
              value: v,
            }),
          }
        : v;
  return { ...body, values };
}

/** a plugin deployment's environment (部署环境变量): `sealed_deploy_env` in place of it while on */
export async function sealedDeployEnv<B extends { deploy_env?: Record<string, string> }>(
  ws: string,
  moduleId: string,
  body: B,
): Promise<B> {
  if (!body.deploy_env) return body;
  const env = await sealedEnvelope(ws, `deploy_env:${moduleId}`, { env: body.deploy_env });
  if (!env) return body;
  const rest: Partial<B> = { ...body };
  delete rest.deploy_env;
  return { ...rest, sealed_deploy_env: env } as unknown as B;
}

/** a test environment account's password or token: `sealed_secret` in its place while on */
export async function sealedEnvSecret<B extends { secret?: string }>(
  ws: string,
  body: B,
): Promise<B> {
  if (!body.secret) return body;
  const env = await sealedEnvelope(ws, 'env_account', { secret: body.secret });
  if (!env) return body;
  const rest: Partial<B> = { ...body };
  delete rest.secret;
  return { ...rest, sealed_secret: env } as unknown as B;
}
