import { LAYOUT_QUERIES, LAYOUT_BUTTON_TOOLS, UI_SLOTS } from '@cloudcraft/core-protocol';
import { obj, str, oneOf, unknown } from '@cloudcraft/durable-session';
import { describeLayout } from '@cloudcraft/ui-spec';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { createDraft } from '../service/layout-service.ts';
import { ctxOf, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

export function layoutTools(d: WorkToolDeps, timeoutMs: number, viewTimeoutMs?: number): AiTool[] {
  return [
    defineAiTool({
      name: 'draft_layout',
      notInTasks: true,
      version: '1',
      description: describeLayout({ queries: LAYOUT_QUERIES, tools: LAYOUT_BUTTON_TOOLS }),
      parameters: obj({ slot: oneOf(UI_SLOTS), spec: unknown(), note: str({ maxLength: 80 }) }),
      effect: 'read',
      needsCalls: true,
      describe: () => tr('ly.draft_build'),
      run: (a, call) =>
        refusing(async () => {
          const tries = [...(call.calls?.values() ?? [])].filter((x) => x.tool === 'draft_layout');
          if (tries.length > 2 || tries.some((x) => x.text.startsWith('Draft ready')))
            return { text: 'Stop drafting. Answer in plain text.' };
          // 接管发生在请求之后时，不用新读到的版本冒充模型看到的版本。
          if (!call.layoutSkill)
            return { text: 'Request the layout draft again with the current layout Skill.' };
          try {
            const card = await createDraft(
              { ...ctxOf(d, call), timeoutMs, viewTimeoutMs },
              a.slot,
              a.spec,
              a.note,
              call.layoutSkill,
            );
            return {
              text: `Draft ready, nothing is saved yet. The person sees it with a Save button. Only when they say to save it, call save_layout with draft_id ${card.draft_id}.`,
              cards: { layout_draft: card },
            };
          } catch (e) {
            if (e instanceof ApiFailure && e.code === 'layout.check_failed')
              return { text: 'Fix the draft: ' + JSON.stringify(e.data) };
            throw e;
          }
        }),
    }),
  ];
}
