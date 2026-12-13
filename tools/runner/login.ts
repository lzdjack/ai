// 演练用的环境登录（06 §5.2 browser_login）：模拟测试环境改成要登录，像人一样登记一个环境账号，
// 返回流程里步骤要带的 env_accounts；演练结束 restore() 把环境改回不用登录。
import type { Config } from '@cloudcraft/config';
import type { BotEnvAccount } from '@cloudcraft/core-protocol';
import { accountSettings, schema, signAccessToken } from '@cloudcraft/server';
import { SIM_ENV_ACCOUNTS, SIM_ENV_PASSWORD } from '@cloudcraft/sim';
import { eq } from 'drizzle-orm';
import type { startHarness } from './harness.ts';

type Harness = Awaited<ReturnType<typeof startHarness>>;

export async function envLogin(
  c: Config,
  h: Harness,
  simBase: string,
  envUrl: string,
  role: string,
): Promise<{ accounts: BotEnvAccount[]; restore: () => Promise<void> }> {
  const setLogin = (on: boolean) =>
    fetch(`${simBase}/__sim/envs/test/auth`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ require_login: on }),
    });
  const token = signAccessToken(accountSettings(c), h.team.user);
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  await setLogin(true);
  const base = `/v1/workspaces/${h.team.ws}/projects/${h.team.project}`;
  const envs = (await call('GET', `${base}/environments`)).items as {
    id: string;
    env_code: string;
  }[];
  const envId =
    envs.find((e) => e.env_code === 'test')?.id ??
    ((
      await call('POST', `${base}/environments`, {
        env_code: 'test',
        name: '测试环境',
        env_tier: 'test_gate',
        entry_url: envUrl,
      })
    ).id as string);
  const user = SIM_ENV_ACCOUNTS[0].username;
  const made = await call('POST', `${base}/environments/${envId}/accounts`, {
    role_name: role,
    credential_type: 'password',
    account_name: user,
    secret: SIM_ENV_PASSWORD,
    data_permission: 'read_write',
  });
  const id = (made.account as { id: string }).id;
  const [row] = await h.asOwner((tx) =>
    tx.select().from(schema.envAccounts).where(eq(schema.envAccounts.id, id)),
  );
  return {
    accounts: [
      {
        role,
        account_name: user,
        credential_type: 'password',
        credential_ref: row!.secretId,
        read_only: false,
      },
    ],
    restore: async () => {
      await setLogin(false).catch(() => {});
    },
  };
}
