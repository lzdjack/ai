// 来源采集和连接器：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import {
  collectNowAction,
  deleteConnectorAction,
  deleteTriggerAction,
} from '../../src/actions/settings/connectors.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([collectNowAction, deleteTriggerAction, deleteConnectorAction]);

it('停用的连接器不去收单；还有仓库在用的连接器删不了', async () => {
  const b = bench();
  const s = await b.demoSpace(deleteConnectorAction);
  const id = s.picked.get('备用工单源')!;
  await b.su.query("update connectors set status = 'disabled' where id = $1", [id]);
  expect(await b.talk(s, s.userId, collectNowAction, { connector: '备用工单源' })).toBe(
    'connector.disabled',
  );
  await b.su.query('update repos set connector_id = $1 where id = $2', [
    id,
    s.picked.get('demo/admin'),
  ]);
  expect(await b.talk(s, s.userId, deleteConnectorAction, { connector: '备用工单源' })).toBe(
    'connector.in_use',
  );
}, 60_000);
