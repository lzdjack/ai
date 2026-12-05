// Token 费用's top-bar capsule of today's cost (06 §12.2; design PC-Token费用), drawn by the core for a
// top-bar view declared with `page: "token_cost"` until plugins can read every project the viewer may
// see (M2s-4). It only reads what the plugin's `summary` tool answers; a click opens the plugin's Dock
// entry, whose page is the plugin's own interface.
import type { PluginViewItem, TokenCostSummary } from '@cloudcraft/core-protocol';
import { BoltIcon, useT } from '@cloudcraft/ui-kit';
import { useMemo } from 'react';
import { useRead } from './plugin-read.ts';
import type { PluginCalls } from './plugin-slots.tsx';

/** what the capsule reads through: the plugin tools and the caller's gates */
export type TokenCostCalls = PluginCalls;

const yuan = (n: number) => `¥${n.toFixed(1)}`;

function costTools(calls: TokenCostCalls, moduleId: string) {
  const run = async <T,>(project: string, tool: string, args: Record<string, unknown>) =>
    (await calls.callTool(moduleId, tool, { project_id: project, arguments: args }))
      .structuredContent as T;
  return {
    summary: (project: string, days: number) => run<TokenCostSummary>(project, 'summary', { days }),
    async may(project: string, tool: string) {
      const caps = await calls.capabilities(project);
      return caps.items.some(
        (c) => c.module_id === moduleId && c.tool.name === tool && c.gate.allowed,
      );
    },
  };
}

/**
 * 「今日费用 ¥x」 in the top bar: today's cost of every project the caller may look at, and the
 * assistant's once (it is the same in each answer). A click opens the plugin's page.
 */
export function TokenCostCapsule(p: {
  calls: TokenCostCalls;
  v: PluginViewItem;
  projects: { id: string; name: string }[];
  onOpen: () => void;
}) {
  const t = useT();
  const tools = useMemo(() => costTools(p.calls, p.v.module_id), [p.calls, p.v.module_id]);
  const ids = p.projects.map((x) => x.id).join();
  const today = useRead(ids || null, async () => {
    const all = await Promise.all(
      p.projects.map(async (x) =>
        (await tools.may(x.id, 'summary').catch(() => false))
          ? tools.summary(x.id, 7).catch(() => null)
          : null,
      ),
    );
    const got = all.filter((x): x is TokenCostSummary => !!x);
    if (!got.length) return null;
    return got.reduce((n, x) => n + x.today.cost, 0) + got[0]!.assistant.today;
  });
  if (today.data === null) return null;
  return (
    <button
      type="button"
      className={`pill glass cc-status-pill pl-capsule tc-capsule is-${today.error ? 'warning' : 'neutral'}`}
      title={p.v.module_name}
      onClick={today.error ? today.reload : p.onOpen}
    >
      <BoltIcon width={14} height={14} className="tc-capsule-ic" />
      <span className="ell">
        {today.error
          ? t('pl.down.capsule', { name: p.v.title })
          : today.data === undefined
            ? p.v.title
            : t('tc.capsule', { v: yuan(today.data) })}
      </span>
    </button>
  );
}
