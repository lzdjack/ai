// 装好插件以后，AI 建议它要做的事由哪个插件来做、内容怎么对应（docs/10 §7.4）。只是建议：答得不对、不合两边清单的都丢掉，由人
// 自己选；人同意了才存（actions/plugins/reach.ts 的 link）。
import crypto from 'node:crypto';
import { LinkArgs, type LinkOption, type LinkSuggestions } from '@cloudcraft/core-protocol';
import { askOnce } from '@cloudcraft/durable-session';
import { Value } from 'typebox/value';
import type { Db } from '../db/client.ts';
import { gatewayOf } from '../service/ai-settings-service.ts';
import { countUsage, usedOf, usedUp } from '../service/ai-usage-service.ts';
import { inWorkspace } from '../service/iam-service.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import { manifestOf } from '../service/module-keys.ts';
import {
  assertMay,
  installedModule,
  linkAt,
  linkFault,
  optionsFor,
} from '../service/plugin-links.ts';
import { linkInstructions } from './role-rules.ts';

const ANSWER_TOKENS = 1_500;
const ASK_MS = 30_000;

export async function suggestLinks(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  id: string,
): Promise<LinkSuggestions> {
  const open = await inWorkspace(db, userId, ws, async (tx) => {
    await assertMay(tx, userId, null);
    const manifest = manifestOf(await installedModule(tx, id));
    const needs = [];
    for (const need of manifest.needs ?? [])
      if (!(await linkAt(tx, id, need.key, null)))
        needs.push({ need, options: await optionsFor(tx, id, need.key) });
    return {
      manifest,
      needs,
      may: !(await usedUp(tx, ws, userId)),
      gateway: await gatewayOf(tx),
    };
  });
  const some = open.needs.filter((n) => n.options.length);
  const nothing: LinkSuggestions = {
    items: open.needs.map((n) => ({ need: n.need.key, option: null, choices: n.options.length })),
  };
  if (!proxy || !some.length || !open.may) return nothing;

  const token = crypto.randomBytes(32).toString('hex');
  let asked: { api: string; model: string } | undefined;
  let answer: Map<string, Answered>;
  try {
    const [{ port }, opened] = await Promise.all([
      proxy.info(),
      proxy.openRound(token, {
        max_requests: 1,
        ...(open.gateway ? { gateway: open.gateway } : {}),
      }),
    ]);
    asked = opened;
    answer = answered(
      await askOnce(
        {
          api: opened.api,
          model: opened.model,
          baseUrl: `http://127.0.0.1:${port}/llm`,
          apiKey: token,
        },
        {
          system: linkInstructions(),
          text: JSON.stringify({
            plugin: { name: open.manifest.name, about: open.manifest.about?.does ?? '' },
            needs: some.map(({ need, options }) => ({
              ...need,
              options: options.map((o) => ({ ...o, args: undefined })),
            })),
          }),
          maxTokens: ANSWER_TOKENS,
          signal: AbortSignal.timeout(ASK_MS),
        },
      ),
    );
  } catch {
    return nothing;
  } finally {
    const used = await proxy.closeRound(token).catch(() => null);
    if (asked && used) {
      const model = asked.model;
      const tokens = usedOf(asked.api, used);
      await inWorkspace(db, userId, ws, (tx) =>
        countUsage(tx, ws, { userId, source: 'plugin', model, ...tokens }),
      ).catch(() => {});
    }
  }
  return inWorkspace(db, userId, ws, async (tx) => {
    const items: LinkSuggestions['items'] = [];
    for (const { need, options } of open.needs) {
      const a = answer.get(need.key);
      const o = a && options.find((x) => x.module_id === a.module_id && x.target === a.target);
      const args = need.kind === 'data' ? {} : a?.args;
      const fits =
        o &&
        args &&
        !linkFault(need, manifestOf(await installedModule(tx, o.module_id)), {
          target: o.target,
          args,
        });
      const option: LinkOption | null = fits ? { ...o, args } : null;
      items.push({ need: need.key, option, choices: options.length });
    }
    return { items };
  });
}

interface Answered {
  module_id: string;
  target: string;
  args: LinkArgs;
}

/** 读得懂的几条，按要做的事 */
export function answered(text: string): Map<string, Answered> {
  const out = new Map<string, Answered>();
  try {
    const { items } = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? '') as { items?: unknown };
    for (const x of Array.isArray(items) ? (items as Record<string, unknown>[]) : []) {
      const args = x.args ?? {};
      if (
        typeof x.need === 'string' &&
        typeof x.module_id === 'string' &&
        typeof x.target === 'string' &&
        Value.Check(LinkArgs, args)
      )
        out.set(x.need, { module_id: x.module_id, target: x.target, args });
    }
  } catch {
    // 读不懂：由人选
  }
  return out;
}
