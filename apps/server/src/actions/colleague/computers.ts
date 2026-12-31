// 本人自己的电脑（docs/10 §6.2、06 §16.2 D4）：AI 开浏览器、跑命令时用它。登记要在那台电脑上点，移除在哪都行。
import { Type } from 'typebox';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { removeMyComputer } from '../../service/computer-service.ts';
import { defineAction } from '../define.ts';
import { row } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { closed, COMPUTER, mine } from './targets.ts';

export const connectComputer = defineAction({
  ...mine,
  id: 'colleague.connect_computer',
  fix: 'remove',
  description:
    '让 AI 用这个人自己的电脑开浏览器、跑命令，不再用服务器上的。你只打开登记的窗口；用隔离的工作区还是直接用这台电脑，由人在那台电脑的云匠桌面端里选好再点登记。',
  use_when: '人说让你用他自己的电脑、登记本机、连上他这台机器。',
  not_for: '加一台修单或发布的执行器；移除已经登记的电脑；现在就在电脑上跑命令。',
  examples: [
    { say: '你用我这台电脑干活吧', args: {} },
    { say: '把我的本机登记一下给 AI 用', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'person',
  on: SPACE,
  ref: null,
  check: async () => null,
  // 登记码只还给点按钮的人，不进操作记录
  repeat: 'safe',
  async prepare(host, who) {
    if (!host.deviceCode) throw new Error('device codes are not given to actions');
    return host.deviceCode(who);
  },
  run: async () => ({}),
  form: async () => ({}),
  card: async () => ({ text: tr('ai.card.connect_computer'), fields: [] }),
});

export const removeComputer = defineAction({
  ...mine,
  id: 'colleague.remove_computer',
  fix: 'again',
  description:
    '移除这个人登记给 AI 用的电脑，它马上连不上来；电脑里的文件不动。要再用得在那台电脑上重新登记。',
  use_when: '人说别再用他的电脑了、移除本机。',
  not_for: '停用执行器；只是不让 AI 直接用本机文件（在 AI 能做什么里关）；停掉正在跑的命令。',
  examples: [
    { say: '别再用我的电脑了，把它移除', args: {} },
    { say: '登记的那台本机去掉吧', args: {} },
  ],
  input: Type.Object({ computer: Type.Optional(Type.String({ format: 'uuid' })) }, closed),
  page_only: ['computer'],
  level: 'confirm',
  on: COMPUTER,
  ref: 'computer',
  check: async () => null,
  async run(tx, _ctx, userId, c) {
    if (!(await removeMyComputer(tx, userId, c.id)))
      throw new ApiFailure(404, 'computer.not_found');
    return {};
  },
  card: async (_tx, _userId, c) => ({
    text: tr('ai.card.remove_computer'),
    fields: [
      row('now', tr(c.state === 'online' ? 'aic.pc.local_on' : 'aic.pc.local_off')),
      row('note', tr('ai.card.remove_computer.note')),
    ],
  }),
});
