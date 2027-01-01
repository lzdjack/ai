// 登记一个操作（docs/10 §3.1）：做什么、什么时候用、要什么权限、现在能不能做、怎么做，写在一处，按钮和 AI 都从这里走。
// 说明文字就是发给 AI 的提示词，也原样显示在「能做的操作」里。
import type {
  ComputerDeviceCode,
  ActionLevel,
  ActionRepeat,
  AiCardField,
  AiTaintSource,
  CorePermission,
} from '@cloudcraft/core-protocol';
import type { Static, TObject } from 'typebox';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import type { LoginClient, SpokenVia } from '../db/events.ts';
import type { AttentionSettings } from '../service/attention-settings.ts';
import { ApiFailure } from '../service/errors.ts';
import { hasText } from '../service/i18n.ts';
import type { AccountSettings, Joining } from '../service/account-service.ts';
import type { OplogSettings } from '../service/oplog-service.ts';
import type { ModuleSettings } from '../service/module-service.ts';
import type { ConnectorRegistry } from '../service/plugins.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import type { SameSettings } from '../service/same-settings.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { Vault } from '../service/vault.ts';

/** 操作的对象：库里的一行，属于哪个项目（整个空间的没有） */
export interface TargetRow {
  id: string;
  projectId: string | null;
}
export interface TargetKind<T extends TargetRow> {
  type: string;
  /** 按编号或人说的名字找，没说的是空的；找不到、看不见的抛 404。lock：接着要改它 */
  find(tx: Tx, ref: string, lock: boolean): Promise<T>;
}

/** 为什么现在不能做；code 的话在词条 `error.<code>` 里 */
export interface Refusal {
  status: number;
  code: string;
  /** 那句话里要填的，和页面接着要用的 */
  data?: unknown;
}

/** 做操作要用到的服务。读代码平台、要密钥的事只经 vault：确认卡点完是在 AI 回合进程里做的，那里没有主密钥 */
export interface ActionHost {
  db: Db;
  vault: Vault;
  /** 装了哪些连接器；不传只有自带的几种 */
  connectors?: ConnectorRegistry;
  /** 插件服务的设置；没有就查不了插件的数据 */
  plugins?: PluginSettings | undefined;
  /** 模型代理；没有就试不了模型 */
  proxy?: ModelProxy;
  /** 合到一起的几个上限（CC_AI_SAME_*）；不传用推荐默认值 */
  find?: { same: SameSettings };
  /** 账号这一套的设置；只有页面接口给，AI 那边没有，生成重置密码的链接要用 */
  accounts?: AccountSettings;
  /** 换空间、改密码要用的限流和邮件设置；没有就做不了 */
  joining?: Joining | undefined;
  /** 登记电脑用的码：要主密钥，只有页面接口给得出 */
  deviceCode?: (who: { userId: string; ws: string }) => ComputerDeviceCode;
  /** 操作记录留多久、删掉的多久以内能恢复；不传用推荐默认值 */
  oplog?: OplogSettings | undefined;
  /** 主动检查查什么算要关注（CC_AI_ATTENTION_*）；不传用推荐默认值 */
  attention?: AttentionSettings | undefined;
  /** 插件卸载后留多久、一次调用最多多久、外部市场多久读一次；不传用推荐默认值 */
  modules?: ModuleSettings | undefined;
}

/** 换空间、改密码要用的设置 */
export function joiningOf(host: ActionHost): Joining {
  if (!host.joining) throw new Error('account settings are not given to actions');
  return host.joining;
}

/** AI 替人说的这一次；人在页面上点的没有 */
export interface SpokenTurn {
  sessionId: string;
  /** 照哪句话做的；认不出是哪句的为空 */
  entryId: number | null;
  /** 这一回合人说的话 */
  said: string;
  /** 认定了是人这一回合要做的，或者他点过确认卡 */
  sure: boolean;
  /** 这一回合读过外面来的内容 */
  outside: boolean;
}

type Unsaid = 'do' | 'submit';

/** 做的时候另外给的 */
export interface RunWith<P = unknown> {
  host: ActionHost;
  /** prepare 读回来的 */
  prepared: P;
  /** 人是在哪里点的、说的 */
  client: LoginClient;
  /** 出了确认卡的，人是在哪里点的 */
  confirmedVia: SpokenVia | null;
  spoken: SpokenTurn | null;
}

export interface ActionSpec<I extends TObject, T extends TargetRow, P = unknown> {
  /** 「哪一类.做什么」，定了不改；名字、谁能做、做完说的话在词条 `action.<id>.title/who/done` */
  id: string;
  /** 在哪一页：词条 `action.page.<page>` */
  page: string;
  /** 直接放在 AI 手边时的工具名；不写就只能去找 */
  at_hand?: string;
  /** 做了以后会怎样 */
  description: string;
  use_when: string;
  /** 不管什么，防止和相似的操作弄混 */
  not_for: string;
  examples: readonly { say: string; args: Partial<Static<I>> }[];
  input: I;
  /** 只有页面会带的几项，不给 AI 看 */
  page_only?: readonly (keyof Static<I> & string)[];
  /** 哪一项填「是哪次对话」：AI 做的时候自动带上，不给 AI 看，也要写进 page_only */
  chat?: keyof Static<I> & string;
  /** 要人自己填的几项（密码）：不给 AI 看有这几项，操作记录里只写「填了」 */
  by_person?: readonly (keyof Static<I> & string)[];
  level: ActionLevel;
  /** 只是打开、切换、筛选给人看，什么都不改：不用先说过，「只能看」时也能做（docs/10 §3.6） */
  looks?: true;
  /**
   * 认不定是人这一回合说的时候怎么办；不写就先出卡问他。`do`：AI 自己可以做，不问（记一件事）；`submit`：不出卡，
   * 照样来做，由 run 看 `spoken.sure` 只算提交。看给了哪几项才知道的写成函数
   */
  unsaid?: Unsaid | ((args: Static<I>) => Unsaid | undefined);
  /**
   * 会动到云匠外面时必填（docs/10 §13.2）：问代码平台、连接、模型的（有 prepare），发出去就收不回的。没关系的，对方一时
   * 没有回答会自动再试
   */
  repeat?: ActionRepeat;
  /**
   * 改已有内容的，页面要带上它看到的是哪一版（`rev`、`base_version_no`）或者原来是什么（`was`），写在 page_only 里
   * （docs/10 §13.4）；不用带的在这里写为什么
   */
  no_rev?: NoRev;
  /** 结果里有外面来的文字时写是哪一种：AI 读过以后，这一回合再做别的要先问人 */
  taints?: AiTaintSource;
  /** 改的是事项上写的内容：那一种事项限定了「谁能改」的，还要是其中的人（docs/10 §8.9） */
  edits_item?: true;
  /** 要哪项权限；不看权限项的写 null，在 check 里判断 */
  permission: CorePermission | null;
  /** 要的是整个空间的权限，只在这个项目里有的不算 */
  whole_space?: true;
  on: TargetKind<T>;
  /** 哪一项说的是对象；整个空间的没有，写 null */
  ref: (keyof Static<I> & string) | null;
  /** 现在能不能做；args 为 null 是页面在问按钮要不要变灰。只有这一处判断，执行前再跑一次 */
  check(tx: Tx, userId: string, target: T, args: Static<I> | null): Promise<Refusal | null>;
  /**
   * 要先问代码平台的，在事务外做完：事务里不做网络调用。权限和 check 先过了才会来，抛出的原因和 check 的
   * 一样给人看
   */
  prepare?(
    host: ActionHost,
    who: { userId: string; ws: string },
    target: T,
    args: Static<I>,
  ): Promise<P>;
  /** 真正去做，用 service 里的代码；返回的结果会存下来，同一个编号再来就给这一份 */
  run(
    tx: Tx,
    ctx: ActorCtx,
    userId: string,
    target: T,
    args: Static<I>,
    more: RunWith<P>,
  ): Promise<Record<string, unknown>>;
  /** level 为 undoable 时必填；多数用 service 里的 undoWrites：照这次留下的操作记录写回去 */
  undo?(tx: Tx, ctx: ActorCtx, run: ActionRun): Promise<void>;
  /** 没有 undo 的必填：撤不回时告诉人怎么补救，写在词条 `action.fix.<fix>`。none 是没改掉什么，「做过的事」里不列 */
  fix?: Fix;
  /**
   * level 为 person 时必填：页面上那张表单先填好什么，对象换成编号，没有密码。AI 做到这里为止，真正去做的是人在表单上
   * 点的保存；还差哪一步写在词条 `action.<id>.left`
   */
  form?(
    tx: Tx,
    userId: string,
    target: T,
    args: Static<I>,
    host: ActionHost,
  ): Promise<Record<string, unknown>>;
  /** 要问人时确认卡上写的话：做什么、对谁做、现在和做完各是什么样；没说的写明用了哪个默认 */
  card(tx: Tx, userId: string, target: T, args: Static<I>, host: ActionHost): Promise<ActionCard>;
}
/**
 * 不用核对版本的几种：new 新加的，没有旧的可以盖掉；pick 点一下就存，点的就是最后要的样子；own 只有本人能改，一次
 * 只改一项；checked 做之前自己比对过原来的内容
 */
export type NoRev = 'new' | 'pick' | 'own' | 'checked';
const SEEN = ['rev', 'was', 'base_version_no', 'state_digest'];

/** 撤不回的事怎么补救（docs/10 §6.8） */
export const FIXES = [
  'ticket',
  'release',
  'code',
  'outside',
  'change_back',
  'restore',
  'remove',
  'again',
  'allowed',
  'invite',
  'leave',
  'idle',
  'none',
] as const;
export type Fix = (typeof FIXES)[number];
/** 撤不回是因为已经到了云匠外面 */
const OUTSIDE: readonly Fix[] = ['release', 'code', 'outside'];

/** 做过的一次操作 */
export interface ActionRun {
  id: string;
  targetId: string;
  result: Record<string, unknown>;
}
export interface ActionCard {
  text: string;
  fields: AiCardField[];
}
export type Action = ActionSpec<TObject, TargetRow>;

/** 用 service 里算「现在能不能做」的那段代码当 check：它抛出的就是原因 */
export async function refusalFrom(fn: () => Promise<unknown>): Promise<Refusal | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    if (e instanceof ApiFailure) return { status: e.status, code: e.code, data: e.data };
    throw e;
  }
}

export const defineAction = <I extends TObject, T extends TargetRow, P = unknown>(
  a: ActionSpec<I, T, P>,
): Action => a as unknown as Action;

/** 说的是哪一个；没说就是空的 */
export const saidOf = (a: Action, args: Record<string, unknown>) =>
  a.ref ? String(args[a.ref] ?? '') : '';

/** 写给 AI 的几样；插件的功能写的是同样几样（docs/10 §7.2），普通 MCP 服务可能缺 */
export interface Told {
  description?: string | undefined;
  use_when?: string | undefined;
  not_for?: string | undefined;
  examples?: readonly { say: string; args: object }[] | undefined;
}
/** 发给 AI 的说明 */
export const promptOf = (a: Told) =>
  [
    ...(a.description ? [a.description] : []),
    ...(a.use_when ? [`什么时候用：${a.use_when}`] : []),
    ...(a.not_for ? [`不管什么：${a.not_for}`] : []),
    ...(a.examples ?? []).map((e) => `例：「${e.say}」→ ${JSON.stringify(e.args)}`),
  ].join('\n');

/** 服务启动时核对一遍：编号重复、必填没写，直接启动不了 */
export function checkActions(list: readonly Action[]): readonly Action[] {
  const seen = new Set<string>();
  for (const a of list) {
    const bad = (why: string) => new Error(`action ${a.id}: ${why}`);
    for (const k of [a.id, a.at_hand]) {
      if (k === undefined) continue;
      if (seen.has(k)) throw bad(`${k} is registered twice`);
      seen.add(k);
    }
    for (const k of ['description', 'use_when', 'not_for'] as const)
      if (!a[k].trim()) throw bad(`${k} is empty`);
    if (!a.examples.length) throw bad('needs at least one example');
    if (a.level === 'undoable' && !a.undo) throw bad('undoable needs undo');
    if (!a.undo === !a.fix) throw bad('needs either undo or fix');
    if (a.chat && !a.page_only?.includes(a.chat)) throw bad('chat is for page_only');
    if (a.unsaid && (a.level === 'confirm' || a.level === 'person'))
      throw bad('unsaid is for what is done without a card');
    if (a.looks && (a.level !== 'direct' || a.fix !== 'none' || a.unsaid || a.repeat))
      throw bad('looks changes nothing');
    if (!a.repeat && (a.prepare || (a.fix && OUTSIDE.includes(a.fix))))
      throw bad('what reaches outside needs repeat');
    if (
      (a.undo || a.fix === 'change_back') &&
      !a.no_rev === !a.page_only?.some((k) => SEEN.includes(k))
    )
      throw bad('what changes something needs either rev (or was) or no_rev');
    if (a.edits_item && a.on.type !== 'ticket') throw bad('edits_item is for a ticket');
    if ((a.level === 'person') !== !!a.form) throw bad('person and form go together');
    for (const k of [...(a.ref ? [a.ref] : []), ...(a.page_only ?? []), ...(a.by_person ?? [])])
      if (!(k in a.input.properties)) throw bad(`${k} is not in input`);
    for (const k of [
      ...['title', 'who', 'done', ...(a.level === 'person' ? ['left'] : [])].map(
        (x) => `action.${a.id}.${x}`,
      ),
      `action.page.${a.page}`,
      ...(a.fix ? [`action.fix.${a.fix}`] : []),
    ])
      if (!hasText(k)) throw bad(`no text ${k}`);
  }
  return list;
}
