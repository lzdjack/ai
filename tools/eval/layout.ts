// 单独选题，不重建修单题库，不替人确认。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '@cloudcraft/config';
import type {
  AiSessionDetail,
  AiSessionList,
  LayoutDraft,
  UiSpec,
} from '@cloudcraft/core-protocol';
import { accountSettings, signAccessToken } from '@cloudcraft/server';
import { startDrillAi } from '../runner/drill-model.ts';
import { startHarness, waitFor } from '../runner/harness.ts';

export async function evalLayout(c: Config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-layout-'));
  const ai = await startDrillAi(c, { bugs: [], model: true, dir });
  try {
    const h = await startHarness(c, {
      leaseSeconds: 30,
      tasks: { llmProxySocket: ai.llmProxySocket },
    });
    try {
      const token = signAccessToken(accountSettings(c), h.team.user);
      async function call<T>(url: string, body?: object): Promise<T> {
        const res = await fetch(h.server + '/v1/workspaces/' + h.team.ws + url, {
          method: body ? 'POST' : 'GET',
          headers: {
            authorization: 'Bearer ' + token,
            ...(body
              ? { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }
              : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) throw new Error(url + ' ' + res.status);
        return (await res.json()) as T;
      }
      const main = (await call<AiSessionList>('/ai/sessions')).items.find((x) => x.kind === 'main');
      if (!main) throw new Error('没有主对话');
      await call('/ai/commands', {
        type: 'send',
        session_id: main.id,
        mode: 'auto',
        client_msg_id: crypto.randomUUID(),
        text: '工单详情里加一块同一项目最近 30 天的单',
      });
      const id = await waitFor(
        'AI 交回草稿',
        async () => {
          const d = await call<AiSessionDetail>('/ai/sessions/' + main.id);
          if (d.approvals.length) throw new Error('起草不应该要求确认');
          return d.items.find((x) => x.layout_draft)?.layout_draft?.draft_id ?? null;
        },
        180000,
      );
      const row = await call<LayoutDraft>('/layouts/drafts/' + id);
      if (
        row.slot !== 'ticket_side' ||
        !Object.values((row.spec as UiSpec).elements).some((el) => {
          const bind = el.props.bind as
            { query?: string; args?: Record<string, unknown> } | undefined;
          return (
            ['list', 'table'].includes(el.type) &&
            bind?.query === 'find_tickets' &&
            bind.args?.project === '$ticket.project' &&
            bind.args.updated_within_days === 30
          );
        })
      )
        throw new Error('草稿未按当前工单的项目列出最近 30 天的单');
      console.log('AC10e 起草通过');
    } finally {
      await h.close();
    }
  } finally {
    await ai.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
