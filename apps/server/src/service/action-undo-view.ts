// 对话里做过的每一行后面的「撤回」（docs/10 §4.6）：存着的只有是哪一次，撤没撤过在读的时候补。
import type { AiItem } from '@cloudcraft/core-protocol';
import type { Orm, Tx } from '../db/client.ts';
import { undoneAmong } from '../repo/action-run-repo.ts';

export async function fillUndos(tx: Tx | Orm, t: { items: AiItem[]; runs: Map<number, string> }) {
  const done = await undoneAmong(tx, [...t.runs.values()]);
  for (const item of t.items) {
    const run = t.runs.get(item.id);
    if (run) item.undo = { run, done: done.has(run) };
  }
}
