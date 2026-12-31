// 测试里改「AI 同事能做什么」：和页面上点「保存」走同一个操作。
import crypto from 'node:crypto';
import type { AiGuardView, UpdateAiGuardRequest } from '@cloudcraft/core-protocol';
import { runAction } from '../../src/actions/run.ts';
import { changeAiGuard } from '../../src/actions/settings/ai.ts';
import type { Db } from '../../src/db/client.ts';
import { getAiGuard } from '../../src/service/ai-guard-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { testSources } from '../fixtures.ts';

export async function saveGuard(
  db: Db,
  userId: string,
  ws: string,
  { rev, guard }: UpdateAiGuardRequest,
): Promise<AiGuardView> {
  await runAction(
    { db, vault: localVault(db, testSources(), undefined) },
    { userId, ws },
    changeAiGuard,
    { ...guard, rev },
    {
      key: crypto.randomUUID(),
      clientSource: 'pc_ui',
    },
  );
  return getAiGuard(db, userId, ws);
}
