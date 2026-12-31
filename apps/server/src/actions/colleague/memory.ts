// 本人的记忆（docs/10 §6.2、06 §16.2 D12）：只有本人看得到，也不进修单。记了什么不写进操作记录，撤回用另存的那一份。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { keeping } from '../../repo/own-repo.ts';
import {
  confirmMemory,
  deleteMemory,
  memoryText,
  rememberTx,
  updateMemory,
  type MemoryAbout,
} from '../../service/ai-memory-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { lessonText } from '../../service/lesson-service.ts';
import { placeNamed } from '../../service/teach-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { beforeAfter, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { undoOwn } from '../undo.ts';
import { closed, MEMORY, mine } from './targets.ts';

const TEXT_MAX = 500;
const Text = (description: string) =>
  Type.String({ minLength: 1, maxLength: TEXT_MAX, description });
const Which = said('哪一条，用它里面的几个字');

async function aboutOf(tx: Tx, userId: string, name = 'me'): Promise<MemoryAbout> {
  const about = name.trim();
  if (about === 'me' || about === 'team') return { of: about };
  return { of: 'project', projectId: (await placeNamed(tx, userId, about)).id };
}
const aboutText = async (tx: Tx, userId: string, name = 'me') => {
  const about = name.trim();
  return about === 'me' || about === 'team'
    ? tr(`ai.card.about.${about}`)
    : (await placeNamed(tx, userId, about)).name;
};

export const remember = defineAction({
  ...mine,
  id: 'colleague.remember',
  at_hand: 'remember',
  description:
    '给这个人记下一件短短的事，以后的对话里都带着，只有本人看得到。写成没在场的同事也看得懂的一句话：不写「他说」，不写人名，不写对话经过；只写事实，不写给自己的命令，不写密码和密钥。结果里 waits 是 true，说明这一回合读过外面的内容，要等本人在「AI 记住的」里点了确认才用，要告诉他。记完用几个字告诉他记了什么。',
  use_when:
    '人说「记住」「以后都这样」而且说的是他自己、他的习惯；或者你干活时自己弄清了以后用得上的事实（那时 about 写地方的名字或 team，先只给本人用，不要自己去问要不要告诉全队，也不要说全队都有了）。人纠正你、说「以后」的，这一回合就办，不要只答应。',
  not_for:
    '人告诉你的代码、团队、单子该去哪（用 teach，全队都要知道）；一直要照做的要求（加一条要求，只收他的原话）；已经在给你的记忆里有的。',
  examples: [
    { say: '记住，我负责审批中心', args: { text: '负责审批中心', about: 'me' } },
    { say: '记一下我每周五下午不在', args: { text: '每周五下午不在', about: 'me' } },
  ],
  input: Type.Object(
    {
      text: Text('要记的那句话'),
      about: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 120,
          description:
            '说的是谁的事：me 是本人，team 是全团队，别的写地方（项目）的名字；不写就是 me',
        }),
      ),
    },
    closed,
  ),
  level: 'undoable',
  no_rev: 'new',
  unsaid: 'do',
  on: SPACE,
  ref: null,
  check: (tx, userId, _w, a) =>
    refusalFrom(async () => a && memoryText(a.text, await aboutOf(tx, userId, a.about))),
  async run(tx, ctx, userId, _w, a, { spoken }) {
    const about = await aboutOf(tx, userId, a.about);
    const { id, status } = await keeping(tx, ctx, userId, 'memory_items', () =>
      rememberTx(
        tx,
        { userId, workspaceId: ctx.workspaceId },
        {
          text: a.text,
          about,
          sessionId: spoken?.sessionId ?? null,
          tainted: spoken?.outside ?? false,
        },
      ),
    );
    return { memory_id: id, waits: status === 'pending_confirm' };
  },
  undo: undoOwn,
  card: async (tx, userId, _w, a) => ({
    text: tr('ai.card.remember', { text: a.text }),
    fields: [row('memory_about', await aboutText(tx, userId, a.about))],
  }),
});

export const editMemory = defineAction({
  ...mine,
  id: 'colleague.edit_memory',
  description: '改本人的一条记忆，写改完以后的整句话。等确认的那条改了就算确认了。',
  use_when: '人说你记的某件事不对、变了，要改成别的。',
  not_for: '记一件新的事；忘掉一件事；改全队都在用的经验；改要求。',
  examples: [
    {
      say: '你记的「负责审批中心」不对，我现在负责会员中心',
      args: { memory: '负责审批中心', text: '负责会员中心' },
    },
    {
      say: '我改成周四下午不在了，记的那条改一下',
      args: { memory: '周五下午不在', text: '每周四下午不在' },
    },
  ],
  input: Type.Object({ memory: Which, text: Text('改完以后的整句话') }, closed),
  level: 'undoable',
  no_rev: 'own',
  on: MEMORY,
  ref: 'memory',
  check: (_tx, _userId, _m, a) => refusalFrom(async () => a && lessonText(a.text, TEXT_MAX)),
  async run(tx, ctx, userId, m, { text }) {
    await keeping(tx, ctx, userId, 'memory_items', () =>
      updateMemory(tx, { userId, workspaceId: ctx.workspaceId }, m.id, text),
    );
    return {};
  },
  undo: undoOwn,
  card: async (_tx, _userId, m, { text }) => ({
    text: tr('ai.card.edit_memory'),
    fields: beforeAfter(m.text, text),
  }),
});

export const confirmed = defineAction({
  ...mine,
  id: 'colleague.confirm_memory',
  fix: 'remove',
  description: '确认你记下的一条记得对，从现在起用它。只有等确认的才要。',
  use_when: '人看了等他确认的那条记忆，说记得对。',
  not_for: '记一件新的事；改一条记忆；同意全队的经验。',
  examples: [
    { say: '「发版前要跑冒烟」那条记得对', args: { memory: '发版前要跑冒烟' } },
    { say: '等我确认的那条「日志在三号机」没错，用吧', args: { memory: '日志在三号机' } },
  ],
  input: Type.Object({ memory: Which }, closed),
  level: 'direct',
  on: MEMORY,
  ref: 'memory',
  check: (_tx, _userId, m) =>
    refusalFrom(async () => {
      if (m.status !== 'pending_confirm') throw new ApiFailure(409, 'memory.not_pending');
    }),
  async run(tx, ctx, userId, m) {
    await confirmMemory(tx, { userId, workspaceId: ctx.workspaceId }, m.id);
    return {};
  },
  card: async (_tx, _userId, m) => ({
    text: tr('ai.card.confirm_memory', { text: m.text }),
    fields: [],
  }),
});

export const forget = defineAction({
  ...mine,
  id: 'colleague.forget',
  description: '忘掉本人的一条记忆，从下一回合起不再带上。',
  use_when: '人说别再记着某件事、把某条记忆删掉。',
  not_for: '删全队都在用的经验；删要求；删对话。',
  examples: [
    { say: '忘掉我负责审批中心这件事', args: { memory: '负责审批中心' } },
    { say: '别记着我周五下午不在了', args: { memory: '周五下午不在' } },
  ],
  input: Type.Object({ memory: Which }, closed),
  level: 'undoable',
  no_rev: 'own',
  on: MEMORY,
  ref: 'memory',
  check: async () => null,
  async run(tx, ctx, userId, m) {
    await keeping(tx, ctx, userId, 'memory_items', () =>
      deleteMemory(tx, { userId, workspaceId: ctx.workspaceId }, m.id),
    );
    return {};
  },
  undo: undoOwn,
  card: async (_tx, _userId, m) => ({
    text: tr('ai.card.forget', { text: m.text }),
    fields: [],
  }),
});
