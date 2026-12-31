// 合回主分支、发正式，和停下来的那一步重试。做事的代码在 service/delivery-service.ts。
import { Type } from 'typebox';
import {
  mainMergeReady,
  mergeMainIn,
  prodReady,
  releaseProdIn,
  reposIn,
  retryable,
  retryIn,
} from '../../service/delivery-service.ts';
import { tr } from '../../service/i18n.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from '../item/ticket.ts';
import { names } from './shared.ts';

const OnlyItem = Type.Object({ item: ItemRef }, { additionalProperties: false });
const mainOf = (repos: { path: string; branch: string }[]) =>
  names(repos.map((r) => `${r.path} → ${r.branch}`));

export const mergeMain = defineAction({
  id: 'release.merge_main',
  fix: 'code',
  page: 'releases',
  description: '复测通过以后，把修复合回主分支：建好合并请求，等审核人看过才合进去。',
  use_when: '测试通过了，负责人要把代码合回主分支。',
  not_for: '审核已经建好的合并请求；直接发正式。',
  examples: [
    { say: 'M-8 测过了，合回主分支吧', args: { item: 'M-8' } },
    { say: '把 M-12 的代码合到 main', args: { item: 'M-12' } },
  ],
  input: OnlyItem,
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => mainMergeReady(tx, userId, t)),
  async run(tx, ctx, userId, t) {
    await mergeMainIn(tx, ctx, userId, t);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t) {
    const { plan, version } = await mainMergeReady(tx, userId, t);
    return itemCard('release.merge_main', t, [
      ...(version ? [field('version', version)] : []),
      field('into', mainOf(await reposIn(tx, plan, 'main_mr_merge'))),
      field('now', tr(version ? 'ai.card.merge_main.now' : 'ai.card.merge_main.now_untested')),
      field('after', tr('ai.card.merge_main.after')),
    ]);
  },
});

export const toProduction = defineAction({
  id: 'release.to_production',
  fix: 'release',
  page: 'releases',
  description: '把测试通过的版本发到正式环境，真实用户马上会用到；流程这样设的会先合回主分支。',
  use_when: '人明确说要上线、发正式。',
  not_for: '发到测试环境；出了问题要退回上一个版本。',
  examples: [
    { say: 'M-8 可以上线了，发正式', args: { item: 'M-8' } },
    { say: '把 M-12 发到正式环境', args: { item: 'M-12' } },
  ],
  input: OnlyItem,
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t) => refusalFrom(() => prodReady(tx, userId, t)),
  async run(tx, ctx, userId, t) {
    await releaseProdIn(tx, ctx, userId, t);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t) {
    const { plan, env, version, merges } = await prodReady(tx, userId, t);
    const main = merges ? await reposIn(tx, plan, 'main_mr_merge') : [];
    return itemCard('release.to_production', t, [
      ...(version ? [field('version', version)] : []),
      field('to', env),
      field('repos', names((await reposIn(tx, plan, 'prod_build')).map((r) => r.path))),
      field(
        'now',
        tr(version ? 'ai.card.to_production.now' : 'ai.card.to_production.now_untested'),
      ),
      field(
        'after',
        main.length
          ? tr('ai.card.to_production.after_merge', { main: mainOf(main), env })
          : tr('ai.card.to_production.after', { env }),
      ),
    ]);
  },
});

export const retryStep = defineAction({
  id: 'release.retry',
  fix: 'release',
  page: 'releases',
  description: '发布停在失败的那一步，从那一步再来一次，用本人的账号做。',
  use_when: '合并、打包、发布或核对失败了，人说再试一次、重发。',
  not_for: 'AI 修复失败后的重试；没有失败的发布；想发一个新版本。',
  examples: [
    { say: 'M-8 发布失败了，再试一次', args: { item: 'M-8' } },
    { say: 'M-12 打包那一步重来', args: { item: 'M-12' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      /** 页面上点的是哪一步 */
      node_key: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
      already_done: Type.Optional(
        Type.Boolean({
          description:
            '只用在停下的原因是「不确定做成没有」时：人看过、亲口说已经做成了才写 true，这一步不再做，直接往下走',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  page_only: ['node_key'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => retryable(tx, userId, t, a?.node_key)),
  async run(tx, ctx, userId, t, a) {
    await retryIn(tx, ctx, userId, t, a.node_key, a.already_done);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const { step, repo, env, run } = await retryable(tx, userId, t, a.node_key);
    return itemCard('release.retry', t, [
      field('step', step),
      ...(repo ? [field('repos', repo)] : []),
      ...(env ? [field('to', env)] : []),
      field('now', tr('ai.card.retry_step.now', { count: run.attemptNo })),
      field('after', tr(a.already_done ? 'rv.log.already_done' : 'ai.card.retry_step.after')),
    ]);
  },
});
