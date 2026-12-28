// 「怎样算做成了」第 1 条（docs/10 §1.5、§14.3）：不打开页面，只和 AI 说话，一个 Bug 从新建走到发正式。
// 照默认的流程：审核通过就自动发测试，发正式先合回主分支。修代码、打包、合并、部署这些机器做的步骤在这里当作做完了，它们自己的测试在 delivery.int.test.ts。
import { ACTIONS } from '../../src/actions/index.ts';
import type { ActionBench } from './action-bench.ts';
import { releaseAt, type Args } from './action-stages.ts';

/** 说了一句，做成了没有，之后单子和发布到了哪一步 */
export interface Step {
  say: string;
  action: string;
  refused: string | null;
  ticket: string;
  /** 发布停在哪一步 */
  release: string | null;
}

export async function fromReportToProduction(b: ActionBench) {
  const s = await b.demoSpace(undefined, {});
  // 只有一个项目，提了问题当场就建单；有好几个的要先找代码在哪
  await b.su.query('update projects set deleted_at = now() where workspace_id = $1 and id <> $2', [
    s.workspaceId,
    s.projectId,
  ]);
  const steps: Step[] = [];
  const now = async () => {
    const { rows } = await b.su.query<{ id: string; no: string; status: string; at: string }>(
      `select t.id, 'M-' || t.seq_no as no, t.status,
              (select r.node_key from node_runs r join flow_instances f on f.id = r.flow_instance_id
                where f.ticket_id = t.id and f.kind = 'delivery' and r.status not in ('done', 'skipped')
                order by r.created_at desc limit 1) as at
         from tickets t where t.workspace_id = $1`,
      [s.workspaceId],
    );
    return rows[0]!;
  };
  const say = async (words: string, action: string, args: Args) => {
    const a = ACTIONS.find((x) => x.id === action)!;
    const refused = await b.talk(s, s.userId, a, args);
    const t = await now();
    steps.push({ say: words, action, refused, ticket: t.status, release: t.at });
    return t;
  };

  const t = await say('补卡页点了提交没反应，帮我修一下', 'request.new', {
    text: '补卡页点了提交没反应',
  });
  const { no } = t;
  const items = new Map([[no, t.id]]);
  const machines = (at: string) =>
    releaseAt({ s, db: b.db, su: b.su, items, picked: s.picked }, at);
  await b.fixed(s, t.id, no);
  await say(`${no} 看过了，审核通过`, 'item.approve', { item: no });
  await machines('test_mr_review');
  await say(`${no} 的合并请求看过了，合吧`, 'release.approve_merge', { item: no });
  await machines('retest');
  await say(`${no} 在测试环境试过了，没问题`, 'release.retest', { item: no, decision: 'pass' });
  await say(`${no} 可以上线了，发正式`, 'release.to_production', { item: no });
  // 默认的流程里，发正式先把代码合回主分支，这一步也要人审
  await machines('main_mr_review');
  await say(`${no} 合回主分支的请求没问题，合`, 'release.approve_merge', { item: no });
  return { steps, runs: await b.runs(s) };
}
