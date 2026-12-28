// 试采、改采集规则、改显示哪些字段：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { saveRule, ticketFields, trialCollect } from '../../src/actions/settings/intake.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([trialCollect, saveRule, ticketFields]);

it('条件名、字段名写错了说得出有哪些；停用的不试采；新项目说了条件就建一条', async () => {
  const b = bench();
  const s = await b.demoSpace(saveRule);
  const save = (args: object) =>
    b.talk(s, s.userId, saveRule, { connector: '示例工单源', ...args });
  expect(await save({ project: '商城', condition: { label: 'x' } })).toBe(
    'trigger.condition_unknown',
  );
  expect(await save({ condition: { tag: 'bug' } })).toBe('trigger.project_needed');
  expect(await save({ project: '商城' })).toBe('action.nothing_said');
  expect(await save({ project: '商城', fields: [{ field: '颜色', values: ['红'] }] })).toBe(
    'connector.field_not_found',
  );
  expect(
    await save({ project: '商城', fields: [{ field: '客户等级', values: ['VIP'] }] }),
  ).toBeNull();
  // 规则在用的字段去不掉
  expect(
    await b.talk(s, s.userId, ticketFields, { connector: '示例工单源', remove: ['客户等级'] }),
  ).toBe('connector.field_in_use');
  expect(
    await b.talk(s, s.userId, saveRule, {
      connector: '备用工单源',
      project: '商城',
      condition: { tag: 'bug' },
    }),
  ).toBeNull();
  const rows = await b.su.query(
    'select condition, field_conditions from triggers where connector_id = $1',
    [s.picked.get('备用工单源')],
  );
  expect(rows.rows).toEqual([{ condition: { tag: 'bug' }, field_conditions: [] }]);
  await b.su.query("update connectors set status = 'disabled' where id = $1", [
    s.picked.get('备用工单源'),
  ]);
  expect(
    await b.talk(s, s.userId, trialCollect, { connector: '备用工单源', project: '商城' }),
  ).toBe('connector.disabled');
}, 60_000);
