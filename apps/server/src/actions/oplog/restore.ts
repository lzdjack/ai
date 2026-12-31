// 恢复操作记录里的一条（docs/10 §6.2）：删掉的找回来，改过的写回那次之前的样子。
import { RestoreRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { ApiFailure } from '../../service/errors.ts';
import { hasText, tr } from '../../service/i18n.ts';
import {
  eventSaid,
  mayRestore,
  OPLOG_DEFAULTS,
  previewIn,
  restoreIn,
} from '../../service/oplog-service.ts';
import { defineAction, refusalFrom, type TargetKind } from '../define.ts';
import { row, said } from '../settings/targets.ts';

type Entry = Awaited<ReturnType<typeof eventSaid>>;
const ENTRY: TargetKind<{ id: string; projectId: string | null } & Entry> = {
  type: 'operation_log',
  async find(tx, ref) {
    const it = await eventSaid(tx, ref);
    return { id: it.entry.id, projectId: it.entry.projectId, ...it };
  },
};

const shown = (v: unknown, names: Record<string, string>): string | null => {
  if (v === null || v === undefined || v === '') return tr('ol.val.unset');
  if (typeof v === 'boolean') return tr(v ? 'ol.val.on' : 'ol.val.off');
  return typeof v === 'object' ? null : (names[String(v)] ?? String(v)).slice(0, 200);
};

export const restoreRecord = defineAction({
  id: 'oplog.restore',
  fix: 'change_back',
  page: 'oplog',
  description:
    '恢复操作记录里的一条：删掉的找回来（一起删的也一起回来），改过的写回那次修改之前的样子。连接器、环境账号、采集规则、流程要本人在电脑上点确认才恢复。',
  use_when: '人说某样东西删错了要找回来，或者某次改动改错了、要改回之前的样子。',
  not_for:
    '撤回 AI 刚替他做的一件事；把工单打回重修；回滚已经发出去的版本；团队页面回到以前的一版。',
  examples: [
    { say: '把昨天删掉的预发环境找回来', args: { record: '预发环境 删除' } },
    { say: '商城的日志设置改错了，改回之前的', args: { record: '商城 修改' } },
  ],
  input: Type.Object(
    {
      record: said(
        '哪一条：操作记录的编号，或者那样东西的名字，可以加上「删除」「修改」和日期，例如「预发环境 删除」',
      ),
      state_digest: Type.Optional(RestoreRequest.properties.state_digest),
    },
    { additionalProperties: false },
  ),
  page_only: ['state_digest'],
  level: 'confirm',
  // 恢复哪样东西就要哪样东西的管理权限
  permission: null,
  on: ENTRY,
  ref: 'record',
  check: (tx, userId, e) => refusalFrom(() => mayRestore(tx, userId, e.entry)),
  async run(tx, ctx, _userId, e, a, { host, confirmedVia }) {
    const done = await restoreIn(tx, ctx, host.oplog ?? OPLOG_DEFAULTS, e.id, {
      digest: a.state_digest,
      onPc: confirmedVia === 'pc',
    });
    return { name: e.name, ...done };
  },
  async card(tx, userId, e, _a, host) {
    const p = await previewIn(tx, userId, host.oplog ?? OPLOG_DEFAULTS, e.id);
    if (p.event.block) throw new ApiFailure(409, 'oplog.not_restorable', { block: p.event.block });
    const deleted = e.entry.revertMode === 'soft_undelete';
    return {
      text: tr('ai.card.restore', { name: e.name }),
      fields: [
        ...(deleted ? [] : p.changes).map((c) => {
          const [now, after] = [shown(c.current, p.names), shown(c.restored, p.names)];
          return {
            label: tr(hasText(`ol.field.${c.field}`) ? `ol.field.${c.field}` : 'ol.field.other'),
            value: tr('ai.card.change', {
              now: now ?? tr('ol.val.now_version'),
              after: after ?? tr('ol.val.old_version'),
            }),
          };
        }),
        ...p.steps
          .filter((s) => s.code !== 'write_back')
          .map((s) =>
            row(
              'after',
              tr(`ol.step.${s.code}`, { what: p.event.entity_display ?? '', ...s.data }),
            ),
          ),
        ...p.warnings.map((w) => row('note', tr(`ol.warn.${w}`))),
      ],
    };
  },
});
