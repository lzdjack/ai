// 连接器和来源采集：立即采集、测试连接直接做；改设置、改 AI 能看哪些代码、删规则、删连接器先确认，删掉的能在「操作记录」里
// 恢复。令牌由人在页面上填，AI 看不到；测试只用存着的地址，不会把令牌发到一个刚说的地址去。
import {
  AiAccess,
  AiAccessGroup,
  CreateConnectorRequest,
  KERNEL_LOCAL,
  UpdateConnectorRequest,
  type VerifyResult,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import {
  plannedAccess,
  saveAiAccess,
  type AiAccessChange,
} from '../../service/ai-access-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { collectable, collectNow, deleteTrigger } from '../../service/intake-service.ts';
import { connectorOf, listsRepos } from '../../service/plugins.ts';
import { namedIn } from '../../service/named.ts';
import {
  assertCanDisable,
  deleteConnector,
  insertConnector,
  removableConnector,
  saveConnector,
  settingsOf,
  type ConnectorChange,
  type NewConnector,
} from '../../service/source-service.ts';
import { inWorkspace } from '../../service/iam-service.ts';
import { assertConnectable, typesIn } from '../../service/workspace-connectors.ts';
import { defineAction, refusalFrom, type ActionHost } from '../define.ts';
import {
  beforeAfter,
  changedNames,
  changes,
  CONNECTOR,
  list,
  Rev,
  row,
  said,
  TICKET_SOURCE,
  TRIGGER,
  type Change,
} from './targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const Reason = Type.Optional(
  Type.String({ maxLength: 200, description: '人说了为什么才写；没说就不写' }),
);

export const collectNowAction = defineAction({
  id: 'settings.collect_now',
  fix: 'none',
  page: 'sources',
  description:
    '让一个收单的连接器现在就去平台上收一次新单，不等下一次定时。只是排上队，收到几张要过一会儿看「来源采集」。',
  use_when: '人说现在就收一次单、重试采集，或者刚在平台上提了单想马上进来。',
  not_for: '试一下采集条件能收到哪些单；改采集条件；手动新建一张工单。',
  examples: [
    { say: '示例工单源现在收一次单', args: { connector: '示例工单源' } },
    { say: '刚提了个 Bug，让示例工单源马上去采', args: { connector: '示例工单源' } },
    { say: '示例工单源采集失败了，重试一下', args: { connector: '示例工单源' } },
  ],
  input: Type.Object({ connector: said('哪个收单的连接器，用人说的名字；不止一个就先问') }, closed),
  level: 'direct',
  permission: 'core:connectors:manage',
  on: TICKET_SOURCE,
  ref: 'connector',
  check: (_tx, _userId, c) => refusalFrom(async () => collectable(c)),
  async run(tx, ctx, _userId, c) {
    await collectNow(tx, ctx, c);
    return { connector: c.name };
  },
  card: async (_tx, _userId, c) => ({
    text: tr('ai.card.collect_now', { name: c.name }),
    fields: [row('connector', c.name)],
  }),
});

export const deleteTriggerAction = defineAction({
  id: 'settings.delete_trigger',
  fix: 'restore',
  page: 'sources',
  description:
    '删掉一条采集规则，以后不再按它收单。已经收进来的工单不动；能在「操作记录」里恢复，恢复后从那时开始收，中间漏的不补。',
  use_when: '人说某个项目不用再从某个平台收单了。',
  not_for: '只是改采集条件；删掉整个连接器；删已经收进来的工单。',
  examples: [
    { say: '商城不用再从示例工单源收单了', args: { rule: '商城 · 示例工单源' } },
    { say: '不分项目的那条采集规则不要了', args: { rule: '不分项目' } },
    { say: '把商城的采集规则删了', args: { rule: '商城' } },
  ],
  input: Type.Object(
    { rule: said('哪一条采集规则：项目 · 连接器；没指定项目的叫「不分项目」'), reason: Reason },
    closed,
  ),
  level: 'confirm',
  permission: 'core:projects:manage',
  whole_space: true,
  on: TRIGGER,
  ref: 'rule',
  check: async () => null,
  async run(tx, ctx, _userId, t, a) {
    const { event_id } = await deleteTrigger(tx, ctx, t.id, a);
    return { rule: t.name, event_id };
  },
  card: async (_tx, _userId, t) => ({
    text: tr('ai.card.delete_trigger', { rule: t.name }),
    fields: beforeAfter(tr('ai.card.delete_trigger.now'), tr('ai.card.delete_trigger.after')),
  }),
});

const accountsUnder = (tx: Tx, id: string) => removableConnector(tx, id).then((x) => x.length);

export const deleteConnectorAction = defineAction({
  id: 'settings.delete_connector',
  fix: 'restore',
  page: 'connectors',
  description:
    '删掉一个共用的连接器，各人接在它下面的个人账号也一起删。还有仓库或发布配置在用就删不了。能在「操作记录」里恢复；人说密钥泄露了，就同时把存着的密钥销毁，这个恢复不了。',
  use_when: '人说某个连接器不要了、要断开，或者它的密钥泄露了要马上作废。',
  not_for: '先停用一阵子；换密钥；只删一条采集规则；把仓库从项目里移掉。',
  examples: [
    { say: '备用工单源不用了，删掉', args: { connector: '备用工单源' } },
    {
      say: '备用工单源的密钥泄露了，删掉它，密钥也销毁',
      args: { connector: '备用工单源', purge_secret: true },
    },
    { say: '断开备用工单源这个连接器', args: { connector: '备用工单源' } },
  ],
  input: Type.Object(
    {
      connector: said('哪个连接器，用人说的名字；不止一个就先问'),
      purge_secret: Type.Optional(
        Type.Boolean({ description: '人说密钥泄露了才写 true：马上销毁存着的密钥，恢复不了' }),
      ),
      reason: Reason,
    },
    closed,
  ),
  level: 'confirm',
  permission: 'core:connectors:manage',
  on: CONNECTOR,
  ref: 'connector',
  check: (tx, _userId, c) => refusalFrom(() => removableConnector(tx, c.id)),
  async run(tx, ctx, _userId, c, a) {
    const { event_id } = await deleteConnector(tx, ctx, c.id, a);
    return { connector: c.name, event_id };
  },
  card: async (tx, _userId, c, a) => ({
    text: tr('ai.card.delete_connector', { name: c.name }),
    fields: [
      ...beforeAfter(
        tr('ai.card.delete_connector.now', { count: await accountsUnder(tx, c.id) }),
        tr('ai.card.delete_connector.after'),
      ),
      row('secret', tr(`ai.card.delete_connector.${a.purge_secret ? 'purge' : 'keep'}`)),
    ],
  }),
});

// ---------- 测试、改设置 ----------

const Which = said('哪个连接器，用人说的名字；不止一个就先问');
type Connector = Awaited<ReturnType<typeof CONNECTOR.find>>;

export const testConnector = defineAction({
  id: 'settings.test_connector',
  fix: 'none',
  page: 'connectors',
  description:
    '用存着的地址和令牌去平台上连一次，看通不通、是哪个账号、要多久。什么都不改，也不能拿来试一个新地址。',
  use_when: '人问某个连接器还通不通、令牌是不是过期了，或者说测一下连接。',
  not_for: '改地址或换令牌；试采；试模型通不通；看执行器连不连得上。',
  examples: [
    { say: '测一下示例工单源还通不通', args: { connector: '示例工单源' } },
    { say: '备用工单源的令牌是不是过期了，试一下', args: { connector: '备用工单源' } },
    { say: '示例工单源连得上吗', args: { connector: '示例工单源' } },
  ],
  input: Type.Object({ connector: Which }, closed),
  level: 'direct',
  permission: 'core:connectors:manage',
  on: CONNECTOR,
  ref: 'connector',
  check: async () => null,
  repeat: 'safe',
  prepare: (host, who, c) => host.vault.setting(who, 'test', c.id),
  async run(_tx, _ctx, _userId, c, _a, { prepared }) {
    const v = prepared as VerifyResult;
    return {
      connector: c.name,
      what: v.ok
        ? tr('ai.card.test_connector.ok', { who: v.identity ?? '—', ms: v.latency_ms })
        : tr('ai.card.test_connector.failed', { error: v.error_raw ?? '' }),
      verify: v,
    };
  },
  card: async (_tx, _userId, c) => ({
    text: tr('ai.card.test_connector', { name: c.name }),
    fields: [row('connector', c.name)],
  }),
});

interface Edit {
  name?: string;
  status?: 'enabled' | 'disabled';
  config?: Record<string, unknown>;
  credential?: Record<string, unknown>;
}
const shown = (v: unknown) =>
  v === undefined || v === '' || v === null
    ? tr('ai.card.empty')
    : typeof v === 'string'
      ? v
      : JSON.stringify(v);

/** 这种连接器有哪几项设置，叫什么；没有的不收 */
async function knownSettings(
  tx: Tx,
  host: ActionHost,
  c: Parameters<typeof settingsOf>[1],
  config: Record<string, unknown> = {},
) {
  const known = settingsOf(await typesIn(tx, host.connectors), c);
  const odd = Object.keys(config).filter((k) => known && !known.has(k));
  if (known && odd.length)
    throw new ApiFailure(400, 'connector.setting_unknown', {
      said: list(odd),
      names: list([...known].map(([k, name]) => (k === name ? k : `${k}（${name}）`))),
    });
  return known;
}

/** 改了哪几项 */
async function editsOf(tx: Tx, host: ActionHost, c: Connector, a: Edit): Promise<Change[]> {
  const known = await knownSettings(tx, host, c, a.config);
  const now = c.config as Record<string, unknown>;
  const state = (s: string) => tr(`ai.card.connector.${s === 'disabled' ? 'disabled' : 'enabled'}`);
  const all: Change[] = [
    [tr('ai.card.f.name'), c.name, a.name?.trim() ?? c.name],
    [tr('ai.card.f.state'), state(c.status), state(a.status ?? c.status)],
    ...Object.entries(a.config ?? {}).map(([k, v]): Change => [
      known?.get(k) ?? k,
      shown(now[k]),
      shown(v),
    ]),
  ];
  return all.filter(([, was, next]) => was !== next);
}

const Edits = UpdateConnectorRequest.properties;
export const editConnector = defineAction({
  id: 'settings.edit_connector',
  fix: 'change_back',
  page: 'connectors',
  description:
    '改一个连接器：名字、地址这类设置、停用或启用。改了设置会先照新的连一次，连不上就不保存。停用后收单、建分支这些都停，还有仓库或发布配置在用就停不了。',
  use_when: '人说平台换了地址、给连接器改名，或者先停用、重新启用它。',
  not_for: '填或者换令牌（要人自己在连接器里填）；删掉连接器；改采集条件；改 AI 能看哪些代码。',
  examples: [
    { say: '备用工单源先停用', args: { connector: '备用工单源', status: 'disabled' } },
    {
      say: '示例工单源的地址换成 http://new.test 了',
      args: { connector: '示例工单源', config: { base_url: 'http://new.test' } },
    },
    { say: '把备用工单源改名叫老工单', args: { connector: '备用工单源', name: '老工单' } },
  ],
  input: Type.Object(
    {
      connector: Which,
      name: Type.Optional({ ...Edits.name, description: '改成什么名字；没说就不写' }),
      status: Type.Optional({ ...Edits.status, description: 'disabled 停用，enabled 启用' }),
      config: Type.Optional(
        Type.Record(Type.String(), Type.Unknown(), {
          description:
            '只写要改的几项，键用这种连接器的设置名（地址多半是 base_url）；写错了会告诉你有哪几项。不写令牌、密码',
        }),
      ),
      credential: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  by_person: ['credential'],
  level: 'confirm',
  permission: 'core:connectors:manage',
  on: CONNECTOR,
  ref: 'connector',
  check: (tx, _userId, c, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.name?.trim() && !a.status && !a.config && !a.credential)
        throw new ApiFailure(400, 'action.nothing_said');
      if (a.status === 'disabled') await assertCanDisable(tx, c);
    }),
  repeat: 'safe',
  prepare: async (host, who, c, { config, credential }): Promise<ConnectorChange | null> =>
    config || credential
      ? host.vault.setting(who, 'change', { id: c.id, config, credential })
      : null,
  async run(tx, ctx, _userId, c, a, { host, prepared }) {
    const change = prepared as ConnectorChange | null;
    const edits = await editsOf(tx, host, c, a as Edit);
    await saveConnector(tx, ctx, c.id, a as Edit & { rev?: number }, change);
    return {
      connector: c.name,
      what: changedNames([
        ...edits,
        ...(change?.sealed ? [[tr('ai.card.f.secret'), '', ''] as Change] : []),
      ]),
      ...(change ? { verify: change.verify } : {}),
    };
  },
  async card(tx, _userId, c, a, host) {
    const edits = await editsOf(tx, host, c, a as Edit);
    return {
      text: tr('ai.card.edit_connector', { name: c.name }),
      fields: [
        ...changes(edits),
        // 令牌会跟着去新地址；原来选的分组是旧平台上的
        ...(a.config && Object.keys(a.config).length
          ? [row('secret', tr('ai.card.edit_connector.secret'))]
          : []),
        ...(a.config && (c.aiAccess as AiAccess).mode === 'groups'
          ? [row('ai_code', tr('ai.card.edit_connector.ai_code'))]
          : []),
      ],
    };
  },
});

// ---------- 接一个新平台 ----------

interface Connect {
  platform: string;
  name?: string;
  config?: Record<string, unknown>;
  credential?: Record<string, unknown>;
}
/** 说的是哪种平台、填了哪几项；本机的代码目录要在那台电脑上选，这里不列 */
async function platformOf(tx: Tx, host: ActionHost, a: Connect) {
  const types = await typesIn(tx, host.connectors);
  const all = [...types.values()].map((x) => x.manifest);
  // 带着令牌的是页面上点的，给的一定是编号：没找到就是停用了或者还没安装
  if (a.credential) await assertConnectable(tx, a.platform);
  const said =
    all.find((m) => m.id === a.platform) ??
    (a.credential ? connectorOf(types, a.platform).manifest : undefined) ??
    namedIn(
      all.filter((m) => m.id !== KERNEL_LOCAL),
      a.platform,
      'connector.platform',
    );
  await assertConnectable(tx, said.id);
  const known = await knownSettings(tx, host, { pluginId: said.id, config: {} }, a.config);
  return { id: said.id, name: said.name, known };
}

const Create = CreateConnectorRequest.properties;
export const connectPlatform = defineAction({
  id: 'settings.connect',
  fix: 'remove',
  page: 'connectors',
  description:
    '接一个新平台进来：代码平台、工单平台或者发布平台。你把哪种平台、地址填好，令牌或密码由人在打开的表单里自己填；连得上才会存。',
  use_when: '人要接 GitLab 这类代码平台、收单的平台、发布平台，或者说还没连上某个平台。',
  not_for: '改已经接上的连接器；换令牌；从已经接上的平台里加仓库；装插件。',
  examples: [
    {
      say: '接一个 Demo tickets，地址是 http://new.tickets.test',
      args: { platform: 'Demo tickets', config: { base_url: 'http://new.tickets.test' } },
    },
    {
      say: '再连一个 Demo code，名字叫二组代码库',
      args: { platform: 'Demo code', name: '二组代码库' },
    },
    { say: '我想把 Demo tickets 连进来收单', args: { platform: 'Demo tickets' } },
  ],
  input: Type.Object(
    {
      platform: said('哪种平台，用人说的名字；写错了会告诉你有哪几种'),
      name: Type.Optional({ ...Create.name, description: '给它起的名字；人没说就不写' }),
      config: Type.Optional(
        Type.Record(Type.String(), Type.Unknown(), {
          description:
            '人说了的几项设置，键用这种平台的设置名（地址多半是 base_url 或 url）；写错了会告诉你有哪几项。不写令牌、密码',
        }),
      ),
      credential: Type.Optional(Create.credential),
    },
    closed,
  ),
  by_person: ['credential'],
  level: 'person',
  permission: 'core:connectors:manage',
  on: SPACE,
  ref: null,
  check: async () => null,
  repeat: 'safe',
  async prepare(host, who, _w, a): Promise<NewConnector> {
    const { id } = await inWorkspace(host.db, who.userId, who.ws, (tx) => platformOf(tx, host, a));
    return host.vault.setting(who, 'connect', {
      plugin_id: id,
      config: a.config ?? {},
      credential: a.credential ?? {},
    });
  },
  async run(tx, ctx, _userId, _w, a, { host, prepared }) {
    const at = await platformOf(tx, host, a);
    const made = prepared as NewConnector;
    const name = a.name?.trim() || at.name;
    const c = await insertConnector(tx, ctx, { plugin_id: at.id, name }, made);
    return { name, connector_id: c.id, verify: made.verify };
  },
  async form(tx, _userId, _w, a, host) {
    const { id } = await platformOf(tx, host, a);
    if (id === KERNEL_LOCAL) throw new ApiFailure(409, 'local_folder.pick_there');
    return { platform: id, name: a.name, config: a.config ?? {} };
  },
  async card(tx, _userId, _w, a, host) {
    const at = await platformOf(tx, host, a);
    return {
      text: tr('ai.card.connect', { platform: at.name }),
      fields: [
        row('platform', at.name),
        ...(a.name ? [row('name', a.name)] : []),
        ...Object.entries(a.config ?? {}).map(([k, v]) => ({
          label: at.known?.get(k) ?? k,
          value: shown(v),
        })),
      ],
    };
  },
});

// ---------- AI 能看哪些代码 ----------

const accessText = ({ mode, groups }: AiAccess) =>
  mode === 'attached'
    ? tr('ai.card.ai_code.attached')
    : tr('ai.card.ai_code.groups', {
        groups: list(
          groups.map((g) =>
            tr('ai.card.ai_code.group', { path: g.path, level: tr(`cn.ai.${g.level}`) }),
          ),
        ),
      });

async function accessPlan(tx: Tx, host: ActionHost, c: Connector, a: AiAccessChange) {
  if (!listsRepos(await typesIn(tx, host.connectors), c.pluginId))
    throw new ApiFailure(404, 'connector.no_repo_list');
  return plannedAccess(c.aiAccess as AiAccess, a);
}

export const aiCode = defineAction({
  id: 'settings.ai_code',
  fix: 'change_back',
  page: 'connectors',
  description:
    '改 AI 在一个代码平台上能看哪些代码：只看接进来的仓库，或者再加上某几个分组里的全部仓库，每个分组可以只看、也可以能改。',
  use_when: '人说让 AI 能看、能改某个分组的代码，不让它看某个分组了，或者只许看接进来的仓库。',
  not_for: '把仓库接进项目；AI 的电脑能访问哪些网址；改连接器的地址；让 AI 做某类事要不要先问。',
  examples: [
    {
      say: '让 AI 能看示例代码库的 web 分组',
      args: { connector: '示例代码库', add: [{ path: 'web', level: 'look' }] },
    },
    {
      say: '示例代码库里 AI 不能看 shop 分组了',
      args: { connector: '示例代码库', remove: ['shop'] },
    },
    {
      say: 'AI 在示例代码库只能看接进来的仓库',
      args: { connector: '示例代码库', mode: 'attached' },
    },
  ],
  input: Type.Object(
    {
      connector: Which,
      mode: Type.Optional(
        Type.Literal('attached', { description: '人说只许看接进来的仓库才写；加、去掉分组时不写' }),
      ),
      add: Type.Optional(
        Type.Array(
          Type.Object(
            {
              path: Type.String({
                ...AiAccessGroup.properties.path,
                description: '分组的路径，和平台上写的一样，例如 web 或 web/hr',
              }),
              level: Type.Enum(['look', 'fix'], {
                description:
                  'look 只看，fix 能改；人没说能改就写 look。已经有的分组再写一次就是改这一项',
              }),
            },
            closed,
          ),
          { minItems: 1, maxItems: 20 },
        ),
      ),
      remove: Type.Optional(
        Type.Array(said('去掉哪个分组，写路径'), { minItems: 1, maxItems: 20 }),
      ),
      ai_access: Type.Optional(AiAccess),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['ai_access', 'rev'],
  level: 'confirm',
  permission: 'core:connectors:manage',
  on: CONNECTOR,
  ref: 'connector',
  check: (_tx, _userId, c, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.mode && !a.add && !a.remove && !a.ai_access)
        throw new ApiFailure(400, 'action.nothing_said');
      if (a.mode && (a.add || a.remove)) throw new ApiFailure(400, 'connector.ai_groups_invalid');
      plannedAccess(c.aiAccess as AiAccess, a as AiAccessChange);
    }),
  async run(tx, ctx, _userId, c, a, { host }) {
    const next = await accessPlan(tx, host, c, a as AiAccessChange);
    return {
      connector: c.name,
      what: accessText(next),
      saved: await saveAiAccess(tx, ctx, c.id, next, a.rev),
    };
  },
  card: async (tx, _userId, c, a, host) => ({
    text: tr('ai.card.ai_code', { name: c.name }),
    fields: beforeAfter(
      accessText(c.aiAccess as AiAccess),
      accessText(await accessPlan(tx, host, c, a as AiAccessChange)),
    ),
  }),
});
