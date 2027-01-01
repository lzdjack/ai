import {
  ITEM_PAGE_SLOT,
  KEPT_TABS,
  LAYOUT_QUERIES,
  LAYOUT_BUTTON_TOOLS,
  PAGE_PARTS,
  UI_SLOTS,
} from '@cloudcraft/core-protocol';
import { obj, opt, str, oneOf, unknown } from '@cloudcraft/durable-session';
import { describeLayout } from '@cloudcraft/ui-spec';
import { ApiFailure } from '../service/errors.ts';
import { tr } from '../service/i18n.ts';
import { PAGE_DOS } from '../service/item-page-service.ts';
import { itemFieldList } from '../service/layout-item.ts';
import { createDraft } from '../service/layout-service.ts';
import { ctxOf, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

export function layoutTools(d: WorkToolDeps, timeoutMs: number, viewTimeoutMs?: number): AiTool[] {
  return [
    defineAiTool({
      name: 'draft_layout',
      notInTasks: true,
      version: '1',
      description: `${describeLayout({ queries: LAYOUT_QUERIES, tools: LAYOUT_BUTTON_TOOLS, item_fields: itemFieldList() })}
A fields part can also show fields the team added to a kind: key is the field name.
slot item_page is the page a ticket opens on (its tabs, buttons, side column and list). There spec is not a page but a list of changes: [{where: ${PAGE_PARTS.join('|')}, do: ${PAGE_DOS.join('|')}, what: the name shown on the page, name?: new name (rename), to?: first|last|before|after, next_to?: a name, content?}]. do build (where tabs) makes a tab of their own: what is its name, content is the page JSON above. Kept: ${KEPT_TABS.join(', ')} tab. When the person said exactly what to move, rename or remove, do not draft: do the action layout.arrange.`,
      parameters: obj({
        slot: oneOf(UI_SLOTS),
        kind: opt(
          str({
            maxLength: 60,
            description:
              'only with slot item_page: change the page of this one kind of item, by its name',
          }),
        ),
        spec: unknown(),
        note: str({ maxLength: 80 }),
      }),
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
              a.slot === ITEM_PAGE_SLOT ? a.kind : undefined,
            );
            return {
              text: `Draft ready, nothing is saved yet. The person sees it with a Save button. Only when they say to save it, call save_layout with draft_id ${card.draft_id}.`,
              cards: { layout_draft: card },
            };
          } catch (e) {
            if (e instanceof ApiFailure && e.code === 'layout.check_failed')
              return { text: 'Fix the draft: ' + JSON.stringify(e.data) };
            if (e instanceof ApiFailure && e.code.startsWith('item_page.'))
              return {
                text: `Fix the draft: ${tr(`error.${e.code}`, (e.data ?? {}) as Record<string, string>)}`,
              };
            throw e;
          }
        }),
    }),
  ];
}
