// 执行器：改名字、暂停接活做完能撤回；改连接地址、改能不能开电脑、停用先确认。登记新的由 AI 填好表单，命令由人
// 到那台机器上运行。
import {
  CheckRunnerConnectRequest,
  CreateRunnerRequest,
  RenameRunnerRequest,
  RunnerComputerSlots,
  SaveRunnerConnectRequest,
  type RunnerComputerSlots as Slots,
  type RunnerConnectCheck,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { ApiFailure } from '../../service/errors.ts';
import { inWorkspace } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import {
  addRunner as enroll,
  computersSettable,
  credentialsGiven,
  live,
  renameRunner,
  revokeRunner,
  runnerName,
  runnerNow,
  setRunnerDrain,
  updateRunnerComputers,
} from '../../service/runner-admin-service.ts';
import {
  checkRunnerConnect,
  normalizeRunnerUrl,
  savedRunnerUrl,
  saveRunnerConnect,
} from '../../service/runner-connect-service.ts';
import { newEnrollToken } from '../../service/runner-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { beforeAfter, list, Rev, row, RUNNER, said, undoOf } from './targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const RunnerRef = said('哪台执行器，用人说的名字；人没说、又不止一台就先问');
const same = {
  page: 'runners',
  permission: 'core:workspace:manage',
  on: RUNNER,
  ref: 'runner',
} as const;

const New = CreateRunnerRequest.properties;
export const addRunner = defineAction({
  id: 'settings.add_runner',
  fix: 'remove',
  page: 'runners',
  description:
    '登记一台新的执行器。你把名字和用途填好；人在打开的表单里生成安装命令，到那台机器上运行。命令只给人看一次，你看不到。',
  use_when: '人要加一台机器来修单或者发布，或者说没有执行器、没有发布执行器。',
  not_for: '给已有的执行器改名、暂停或停用；改执行器连接的地址；加 AI 同事的电脑。',
  examples: [
    { say: '加一台修单执行器，叫三号机', args: { name: '三号机', role: 'bot' } },
    { say: '登记一台发布执行器', args: { role: 'release' } },
    { say: '我想把机房那台新机器接进来干活', args: {} },
  ],
  input: Type.Object(
    {
      name: Type.Optional({ ...New.name, description: '叫什么名字；人没说就不写' }),
      role: Type.Optional({
        ...New.role,
        description: 'bot 修单用，release 发布用；人没说就不写，表单里能选',
      }),
      computer: New.computer,
      this_computer: Type.Optional(Type.Boolean()),
    },
    closed,
  ),
  page_only: ['computer', 'this_computer'],
  level: 'person',
  permission: 'core:workspace:manage',
  on: SPACE,
  ref: null,
  check: async () => null,
  // 安装命令里的令牌只还给点按钮的人，不进操作记录
  repeat: 'safe',
  prepare: async () => newEnrollToken(),
  async run(tx, ctx, userId, _w, a, { prepared }) {
    const { runner } = await enroll(
      tx,
      ctx,
      userId,
      { ...a, name: a.name ?? '', role: a.role ?? 'bot' },
      prepared as string,
    );
    return { name: runner.name, runner_id: runner.id };
  },
  form: async (_tx, _userId, _w, { name, role }) => ({ name, role }),
  card: async (_tx, _userId, _w, a) => ({
    text: tr('ai.card.add_runner'),
    fields: [
      ...(a.name ? [row('name', a.name)] : []),
      ...(a.role ? [row('kind', tr(`ex.kind.${a.role}`))] : []),
    ],
  }),
});

export const renameRunnerAction = defineAction({
  ...same,
  id: 'settings.rename_runner',
  description: '给一台执行器改名字，只改页面上显示的名字，不影响它干活。',
  use_when: '人要给执行器换个名字。',
  not_for: '改它连接的地址；暂停、停用执行器。',
  examples: [
    { say: '把一号机改名叫修单主机', args: { runner: '一号机', name: '修单主机' } },
    { say: '执行器二号机换个名，叫备用机', args: { runner: '二号机', name: '备用机' } },
    { say: '一号机以后叫机房那台', args: { runner: '一号机', name: '机房那台' } },
  ],
  input: Type.Object(
    {
      runner: RunnerRef,
      name: Type.String({
        ...RenameRunnerRequest.properties.name,
        description: '新的名字，用人说的原样',
      }),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'undoable',
  check: (tx, _userId, r, a) =>
    refusalFrom(async () => {
      await live(tx, r.id);
      if (a) runnerName(a.name);
    }),
  async run(tx, ctx, _userId, r, a) {
    await renameRunner(tx, ctx, r.id, a);
    return { was: r.name, name: runnerName(a.name) };
  },
  undo: undoOf('runners'),
  card: async (_tx, _userId, r, a) => ({
    text: tr('ai.card.runner.rename', { name: r.name }),
    fields: beforeAfter(r.name, runnerName(a.name)),
  }),
});

const taking = (drain: boolean) => tr(drain ? 'ai.card.runner.paused' : 'ai.card.runner.taking');

export const drainRunner = defineAction({
  ...same,
  id: 'settings.drain_runner',
  description:
    '让一台执行器暂停接活，或者恢复接活。暂停以后手上正在做的会做完，不再接新的；排队的交给别的执行器。',
  use_when: '人要维护、重启某台执行器，先别给它派活；或者弄完了让它接着干。',
  not_for: '停下某一张单；永久停用执行器（那是解绑）。',
  examples: [
    { say: '一号机先别接活了，我要重启', args: { runner: '一号机', pause: true } },
    { say: '二号机弄好了，让它接着干活', args: { runner: '二号机', pause: false } },
    { say: '暂停一号机', args: { runner: '一号机', pause: true } },
  ],
  input: Type.Object(
    {
      runner: RunnerRef,
      pause: Type.Boolean({ description: 'true 暂停接活，false 恢复接活' }),
    },
    closed,
  ),
  level: 'undoable',
  no_rev: 'pick',
  check: (tx, _userId, r) => refusalFrom(() => live(tx, r.id)),
  async run(tx, ctx, _userId, r, a) {
    await setRunnerDrain(tx, ctx, r.id, a.pause);
    return { name: r.name, state: taking(a.pause) };
  },
  undo: undoOf('runners'),
  card: async (_tx, _userId, r, a) => ({
    text: tr('ai.card.runner.drain', { name: r.name }),
    fields: beforeAfter(taking(r.drainMode), taking(a.pause)),
  }),
});

const computers = (on: boolean, slots: Slots | null) =>
  on
    ? slots
      ? tr('ai.card.runner.computers_slots', slots)
      : tr('ai.card.runner.computers_on')
    : tr('ai.card.runner.computers_off');

export const runnerComputers = defineAction({
  ...same,
  id: 'settings.runner_computers',
  fix: 'change_back',
  description:
    '改一台执行器上能不能给 AI 同事开电脑，和最多同时开几台。关掉以后新的电脑不会再开在这台机器上。',
  use_when: '人说某台执行器可以、或者不要给 AI 开电脑，或者要改同时开几台。',
  not_for: '改 AI 能访问哪些网址；移除已经连上的个人电脑。',
  examples: [
    { say: '一号机别给 AI 开电脑了', args: { runner: '一号机', enabled: false } },
    { say: '二号机可以给 AI 同事开电脑', args: { runner: '二号机', enabled: true } },
    {
      say: '一号机最多给个人开 2 台电脑，修单开 3 台',
      args: { runner: '一号机', enabled: true, slots: { personal: 2, task: 3 } },
    },
  ],
  input: Type.Object(
    {
      runner: RunnerRef,
      enabled: Type.Boolean({ description: '能不能给 AI 同事开电脑' }),
      slots: Type.Optional(
        Type.Union(
          [
            Type.Object(RunnerComputerSlots.properties, {
              additionalProperties: false,
            }),
            Type.Null(),
          ],
          {
            description:
              '最多同时开几台：personal 个人用的，task 修单用的；人没说就不写，说按机器自动算就写 null',
          },
        ),
      ),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, r, a) =>
    refusalFrom(() => (a ? computersSettable(tx, r.id, a.enabled) : live(tx, r.id))),
  async run(tx, ctx, _userId, r, a) {
    await updateRunnerComputers(tx, ctx, r.id, a);
    const slots = a.slots === undefined ? (r.computerSlots as Slots | null) : a.slots;
    return { name: r.name, state: computers(a.enabled, slots) };
  },
  card: async (_tx, _userId, r, a) => {
    const now = r.computerSlots as Slots | null;
    return {
      text: tr('ai.card.runner.computers', { name: r.name }),
      fields: beforeAfter(
        computers(r.runnerRoles.includes('computer'), now),
        computers(a.enabled, a.slots === undefined ? now : a.slots),
      ),
    };
  },
});

export const revokeRunnerAction = defineAction({
  ...same,
  id: 'settings.revoke_runner',
  fix: 'again',
  description:
    '停用（解绑）一台执行器：它马上连不上来，上面给 AI 开的电脑一起收回，手上的活过一会回到排队里。不能恢复，要再用得重新登记。',
  use_when: '人说某台执行器不要了、停用、解绑。',
  not_for: '只是暂时不接活；停下某一张单。',
  examples: [
    { say: '二号机不要了，停用它', args: { runner: '二号机' } },
    { say: '把执行器一号机解绑', args: { runner: '一号机' } },
    { say: '那台二号机已经报废了，从云匠里去掉', args: { runner: '二号机' } },
  ],
  input: Type.Object({ runner: RunnerRef, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'confirm',
  check: (tx, _userId, r) => refusalFrom(() => live(tx, r.id)),
  async run(tx, ctx, _userId, r, a) {
    const { exposed } = await revokeRunner(tx, ctx, r.id, a.rev);
    return { name: r.name, exposed };
  },
  async card(tx, _userId, r) {
    const [now, given] = [await runnerNow(tx, r.id), await credentialsGiven(tx, r.id)];
    return {
      text: tr('ai.card.runner.revoke', { name: r.name }),
      fields: [
        row(
          'running',
          now.running_tickets.length ? list(now.running_tickets) : tr('ai.card.runner.idle'),
        ),
        ...(given.length ? [row('replace_keys', list(given))] : []),
      ],
    };
  },
});

const address = (url: string | null) => url ?? tr('ai.card.runner.address_default');

export const runnerAddress = defineAction({
  id: 'settings.runner_address',
  fix: 'change_back',
  page: 'runners',
  description:
    '改执行器连接云匠用的地址。以后登记的执行器按新地址连；已经登记的不变，要到那台机器上改。写错了新的执行器会连不上，先检查能不能打开。',
  use_when: '人给了一个网址，说以后执行器连这个地址；或者说改回默认的。',
  not_for: '检查地址能不能打开；改 AI 能访问的网址；改某台执行器的名字。',
  examples: [
    {
      say: '执行器以后连 https://cc.example.com',
      args: { url: 'https://cc.example.com' },
    },
    { say: '执行器的连接地址改回默认的', args: { url: null } },
    {
      say: '把执行器连接地址换成 http://10.0.0.8:8080',
      args: { url: 'http://10.0.0.8:8080' },
    },
  ],
  input: Type.Object(
    {
      url: Type.Union([...SaveRunnerConnectRequest.properties.url.anyOf], {
        description: 'http:// 或 https:// 开头的地址，用人给的原样；改回默认写 null',
      }),
      was: SaveRunnerConnectRequest.properties.was,
    },
    closed,
  ),
  page_only: ['was'],
  level: 'confirm',
  permission: 'core:workspace:manage',
  on: SPACE,
  ref: null,
  check: (_tx, _userId, _w, a) => refusalFrom(async () => a?.url && normalizeRunnerUrl(a.url)),
  async run(tx, ctx, _userId, _w, a) {
    await saveRunnerConnect(tx, ctx, a.url, a.was);
    return { address: address(a.url && normalizeRunnerUrl(a.url)) };
  },
  card: async (tx, _userId, w, a) => ({
    text: tr('ai.card.runner.address'),
    fields: beforeAfter(
      address(await savedRunnerUrl(tx, w.id)),
      address(a.url && normalizeRunnerUrl(a.url)),
    ),
  }),
});

type Checked = { url: string; found: RunnerConnectCheck };

export const checkRunnerAddress = defineAction({
  ...same,
  id: 'settings.check_runner_address',
  fix: 'none',
  description:
    '让云匠服务器自己打开执行器连接地址，看打不打得开、证书是不是自签的。只看，不改地址。',
  use_when: '人问执行器连接地址通不通，或者想换地址前先试一下。',
  not_for: '改这个地址；看某一台执行器在不在线；测试连接器。',
  examples: [
    { say: '执行器的连接地址能打开吗', args: {} },
    {
      say: '先试试 http://localhost:8080 执行器能不能连',
      args: { url: 'http://localhost:8080' },
    },
    { say: '检查一下执行器连接地址', args: {} },
  ],
  input: Type.Object(
    {
      url: Type.Optional(
        Type.String({
          ...CheckRunnerConnectRequest.properties.url,
          description: '要试的地址，用人说的原样；人没说就不写，试现在用的',
        }),
      ),
    },
    closed,
  ),
  level: 'direct',
  on: SPACE,
  ref: null,
  check: (tx, _userId, w, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (a.url) return void normalizeRunnerUrl(a.url);
      if (!(await savedRunnerUrl(tx, w.id))) throw new ApiFailure(409, 'runner.connect_none');
    }),
  repeat: 'safe',
  async prepare(host, who, w, a): Promise<Checked> {
    const url =
      a.url ?? (await inWorkspace(host.db, who.userId, who.ws, (tx) => savedRunnerUrl(tx, w.id)))!;
    return { url: normalizeRunnerUrl(url), found: await checkRunnerConnect(url) };
  },
  async run(_tx, _ctx, _userId, _w, _a, { prepared }) {
    const { url, found } = prepared as Checked;
    const how = found.reachable
      ? tr(found.self_signed ? 'ai.card.runner.opens_own' : 'ai.card.runner.opens')
      : tr(`ex.addr.why.${found.error}`);
    return { address: url, how, found };
  },
  card: async (tx, _userId, w, a) => ({
    text: tr('ai.card.runner.check_address'),
    fields: [row('address', a.url ?? (await savedRunnerUrl(tx, w.id)) ?? '')],
  }),
});
