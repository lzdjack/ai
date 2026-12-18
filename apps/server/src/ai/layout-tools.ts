import { LAYOUT_QUERIES, LAYOUT_BUTTON_TOOLS, UI_SLOTS } from '@cloudcraft/core-protocol';
import { obj, str, oneOf, unknown } from '@cloudcraft/durable-session';
import { describeLayout } from '@cloudcraft/ui-spec';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { createDraft, draft, save } from '../service/layout-service.ts';
import { ensureBuiltinSkills } from '../service/skill-service.ts';
import { acting, ctxOf, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

export function layoutTools(d: WorkToolDeps, timeoutMs: number): AiTool[] {
  return [
    defineAiTool({
      name: 'draft_layout',
      version: '1',
      description: [
        'Draft a team layout for review. board = team board, ticket_side = ticket details, ai_side = beside chat.',
        tr('skill.builtin.layout.body'),
        describeLayout({ queries: LAYOUT_QUERIES, tools: LAYOUT_BUTTON_TOOLS }),
      ].join('\n'),
      parameters: obj({ slot: oneOf(UI_SLOTS), spec: unknown(), note: str({ maxLength: 80 }) }),
      effect: 'read',
      needsCalls: true,
      describe: () => tr('ly.draft_build'),
      run: (a, call) =>
        refusing(async () => {
          const tries = [...(call.calls?.values() ?? [])].filter((x) => x.tool === 'draft_layout');
          if (tries.length > 2 || tries.some((x) => x.text.startsWith('Draft ready')))
            return { text: 'Stop drafting. Answer in plain text.' };
          await acting(d, call, ensureBuiltinSkills);
          try {
            const card = await createDraft(
              { ...ctxOf(d, call), timeoutMs },
              a.slot,
              a.spec,
              a.note,
            );
            return {
              text: 'Draft ready. Wait for the user to choose Save. ' + card.draft_id,
              cards: { layout_draft: card },
            };
          } catch (e) {
            if (e instanceof ApiFailure && e.code === 'layout.check_failed')
              return { text: 'Fix the draft: ' + JSON.stringify(e.data) };
            throw e;
          }
        }),
    }),
    defineAiTool({
      name: 'save_layout',
      version: '1',
      description:
        'Request confirmation to save a reviewed draft. Only after the person explicitly chooses Save.',
      parameters: obj({ draft_id: str({ minLength: 36, maxLength: 36 }) }),
      effect: 'idempotent',
      classify: () => ({ tier: 'workspace', ask: true }),
      describe: async (a, who) => {
        try {
          const row = await draft(ctxOf(d, who), a.draft_id);
          return tr('ly.draft_confirm', {
            slot: tr('ly.' + row.slot),
            n: (row.base_version_no ?? 0) + 1,
          });
        } catch (e) {
          if (e instanceof ApiFailure) return tr('error.layout.draft_not_found');
          throw e;
        }
      },
      run: (a, call) =>
        refusing(async () => {
          const c = ctxOf(d, call);
          const row = await draft(c, a.draft_id);
          try {
            const v = await save(
              c,
              row.slot,
              { ...row, draft_id: a.draft_id },
              call.idempotencyKey,
            );
            return { text: tr('ly.draft_done', { n: v.version_no }) };
          } catch (e) {
            if (e instanceof ApiFailure && e.code === 'layout.stale')
              return { text: tr('ly.draft_stale') };
            throw e;
          }
        }),
    }),
  ];
}
