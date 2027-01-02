// 修单的流程：改的先放进草稿（能撤回），换模板、启用、换回旧的先确认。启用以后，下一轮才照新的走。
import { NODE_INSTRUCTIONS_MAX, WORKFLOW_PRESETS, WorkflowGraph } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { presetGraph } from '../../service/workflow-presets.ts';
import {
  activateWorkflowVersion,
  currentGraph,
  draftIssues,
  editedGraph,
  graphChanges,
  graphOfVersion,
  issueTexts,
  olderVersion,
  publishableDraft,
  publishWorkflow,
  saveWorkflowDraft,
  stepNames,
  useWorkflowPreset,
  withStepEdits,
  type StepEdit,
} from '../../service/workflow-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { beforeAfter, PROJECT, ProjectRef, Rev, row, said, undoOf } from './targets.ts';

const closed = { additionalProperties: false };
const same = {
  page: 'project_settings',
  permission: 'core:projects:manage' as const,
  whole_space: true as const,
  on: PROJECT,
  ref: 'project' as const,
};
const lines = (xs: string[]) => (xs.length ? xs.join('\n') : tr('workflow.change.none'));

const drafted = async (
  tx: Tx,
  projectId: string,
  a: { graph?: WorkflowGraph; edits?: StepEdit[] },
) => a.graph ?? withStepEdits(await editedGraph(tx, projectId), a.edits ?? []);

export const editFlow = defineAction({
  ...same,
  id: 'settings.edit_flow',
  description:
    '改这个项目修单的流程：去掉一步、改一步的名字、说明、写给 AI 的要求、最多做几次。改动先放进草稿，不影响现在的单，要再启用新流程才生效。',
  use_when: '人说修单流程里某一步要去掉或者要改。',
  not_for: '加一步、调换顺序、改跳过条件，这些到流程画布上改；让草稿生效；换成另一套现成的模板。',
  examples: [
    {
      say: '商城的流程里，AI 修复那一步加一条要求：改完先跑一遍 lint',
      args: {
        project: '商城',
        edits: [{ step: 'AI 修复', instructions_more: '改完先跑一遍 lint' }],
      },
    },
    {
      say: '商城修单不用写验收测试了，流程里去掉这一步',
      args: { project: '商城', edits: [{ step: '写验收测试', remove: true }] },
    },
    {
      say: '商城流程里的修后检查最多试 5 次',
      args: { project: '商城', edits: [{ step: '修后检查', max_attempts: 5 }] },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      edits: Type.Optional(
        Type.Array(
          Type.Object(
            {
              step: said('哪一步，用流程里的名字'),
              remove: Type.Optional(Type.Boolean({ description: 'true 就是去掉这一步' })),
              title: Type.Optional(
                Type.String({ minLength: 1, maxLength: 40, description: '新名字' }),
              ),
              description: Type.Optional(
                Type.String({ maxLength: 120, description: '新的一句话说明' }),
              ),
              instructions_more: Type.Optional(
                Type.String({
                  minLength: 1,
                  maxLength: 2000,
                  description: '在写给 AI 的要求后面加上的话；原来的都留着',
                }),
              ),
              instructions: Type.Optional(
                Type.String({
                  maxLength: NODE_INSTRUCTIONS_MAX,
                  description: '整段换成这个；人说要全部重写才用，只加一条用 instructions_more',
                }),
              ),
              max_attempts: Type.Optional(
                Type.Integer({ minimum: 1, maximum: 5, description: '这一步最多做几次' }),
              ),
            },
            closed,
          ),
          { minItems: 1, maxItems: 20, description: '改哪几步' },
        ),
      ),
      graph: Type.Optional(WorkflowGraph),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['graph', 'rev'],
  level: 'undoable',
  check: async (tx, _userId, p, a) =>
    a && !a.graph && !a.edits
      ? { status: 400, code: 'action.nothing_said' }
      : refusalFrom(async () => a && drafted(tx, p.id, a)),
  async run(tx, ctx, _userId, p, a) {
    const was = await editedGraph(tx, p.id);
    const next = await drafted(tx, p.id, a);
    await saveWorkflowDraft(tx, ctx, p.id, next, a.rev);
    return {
      project: p.name,
      changed: lines(graphChanges(was, next)),
      // 能存，但启用不了的地方
      problems: issueTexts(await draftIssues(tx, p.id, next)),
    };
  },
  undo: undoOf('workflow_templates'),
  async card(tx, _userId, p, a) {
    const was = await editedGraph(tx, p.id);
    const next = await drafted(tx, p.id, a);
    return {
      text: tr('ai.card.edit_flow', { project: p.name }),
      fields: [
        row('changes', lines(graphChanges(was, next))),
        ...beforeAfter(stepNames(was), stepNames(next)),
      ],
    };
  },
});

export const usePreset = defineAction({
  ...same,
  id: 'settings.flow_preset',
  fix: 'change_back',
  description:
    '把流程草稿换成一套现成的模板。草稿里原来没启用的改动会没有；现在在用的流程不变，要再启用才生效。',
  use_when: '人说流程想换成某一套现成的模板。',
  not_for: '改其中一步；让草稿生效；换回以前用过的版本。',
  examples: [
    {
      say: '商城的流程换成后端单测那套模板',
      args: { project: '商城', preset: 'backend_unit' },
    },
    { say: '商城只想合回主分支，用那个模板', args: { project: '商城', preset: 'main_only' } },
    {
      say: '商城要走高合规的流程模板',
      args: { project: '商城', preset: 'high_compliance' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      preset: Type.Enum([...WORKFLOW_PRESETS], {
        description:
          'standard_frontend 标准前端修 Bug；backend_unit 后端 / SDK 单测；single_trunk 极简单主干 MR；main_only 只合回主分支；high_compliance 高合规定制',
      }),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  check: async () => null,
  async run(tx, ctx, _userId, p, a) {
    await useWorkflowPreset(tx, ctx, p.id, a.preset, a.rev);
    return { project: p.name, preset: tr(`workflow.preset.${a.preset}`) };
  },
  async card(tx, _userId, p, a) {
    return {
      text: tr('ai.card.flow_preset', {
        project: p.name,
        preset: tr(`workflow.preset.${a.preset}`),
      }),
      fields: [
        ...beforeAfter(stepNames(await editedGraph(tx, p.id)), stepNames(presetGraph(a.preset))),
        row('note', tr('wfe.preset.hint')),
      ],
    };
  },
});

export const publishFlow = defineAction({
  ...same,
  id: 'settings.publish_flow',
  fix: 'change_back',
  description:
    '启用新流程：流程草稿变成正在用的版本，每张单从下一轮开始照它走。旧版本留着，能换回去。',
  use_when: '人说流程改好了、要启用或者发布流程。',
  not_for: '改流程；换回旧流程；发布代码到环境。',
  examples: [
    { say: '商城的流程改好了，启用吧', args: { project: '商城' } },
    { say: '把商城的流程草稿发布出去', args: { project: '商城' } },
    { say: '商城用新流程，开始生效', args: { project: '商城' } },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      note: Type.Optional(
        Type.String({ maxLength: 200, description: '这一版改了什么，人说了才写' }),
      ),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, p) => refusalFrom(() => publishableDraft(tx, p.id)),
  async run(tx, ctx, _userId, p, a) {
    return { project: p.name, version: await publishWorkflow(tx, ctx, p.id, a.note, a.rev) };
  },
  async card(tx, _userId, p) {
    const [now, next] = [await currentGraph(tx, p.id), await publishableDraft(tx, p.id)];
    return {
      text: tr('ai.card.publish_flow', { project: p.name }),
      fields: [
        row('changes', lines(graphChanges(now, next))),
        ...beforeAfter(stepNames(now), stepNames(next)),
      ],
    };
  },
});

export const activateFlow = defineAction({
  ...same,
  id: 'settings.old_flow',
  fix: 'change_back',
  description: '换回以前用过的一版流程，每张单从下一轮开始照它走。流程草稿不动。',
  use_when: '人说新流程不好用，要换回第几版。',
  not_for: '撤回没启用的改动；换成现成的模板；回滚发布的代码。',
  examples: [
    { say: '商城的流程换回第 1 版', args: { project: '商城', version: '1' } },
    { say: '商城新流程不好用，用回 v2', args: { project: '商城', version: '2' } },
    { say: '把商城流程退回到第 2 版', args: { project: '商城', version: '2' } },
  ],
  input: Type.Object(
    { project: ProjectRef, version: said('第几版，只写数字；人没说就先问'), rev: Rev },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, p, a) => refusalFrom(async () => a && olderVersion(tx, p.id, a.version)),
  async run(tx, ctx, _userId, p, a) {
    const v = await olderVersion(tx, p.id, a.version);
    await activateWorkflowVersion(tx, ctx, p.id, v, a.rev);
    return { project: p.name, version: v.versionNo };
  },
  async card(tx, _userId, p, a) {
    const v = await olderVersion(tx, p.id, a.version);
    const [now, next] = [await currentGraph(tx, p.id), await graphOfVersion(tx, v.id)];
    return {
      text: tr('ai.card.old_flow', { project: p.name, version: v.versionNo }),
      fields: [
        row('changes', lines(graphChanges(now, next))),
        ...beforeAfter(stepNames(now), stepNames(next)),
      ],
    };
  },
});
