// 电脑和执行器协议（docs/06 §16.2 D4、§16.8，AC5-1）。执行器在电脑里（或成员自己的电脑上）主动连出到执行器网关，
// 网关下发命令、执行器回结果。带副作用的命令都有调用编号（AI 工具调用的 call_key），执行器按它记账：同一个编号
// 再来一次，回的是第一次的结果，进程不会起第二个。
import { Type, type Static } from 'typebox';
import { AI_ENV_KINDS } from './ai-colleague.ts';

/** 网关和执行器都认的协议版本；握手时取两边都支持的最高一个 */
export const COMPUTER_PROTOCOL = { min: 2, max: 2 } as const;

export const COMPUTER_PATHS = {
  /** 执行器拿一次性登记码换电脑身份 */
  enroll: '/v1/computers/enroll',
  /** 执行器连上来的 WebSocket */
  connect: '/v1/computers/connect',
  /**
   * 本机隔离工作区出网的 WebSocket（AC5-4c）：执行器给隔离区开的本机出口每来一条连接，就拨一条上来，网关转给出口代理。
   * 第一句是 `ComputerEgressHello`，网关接通出口代理后回一句 `ready`，之后两边只传字节（二进制帧）
   */
  egress: '/v1/computers/egress',
} as const;

/**
 * 电脑隔离到什么程度（§16.8 capabilities.isolation）。`sandbox` 是成员自己电脑上的隔离工作区（系统自带沙箱，
 * 读不到钥匙和登录），`host` 是直接在电脑上跑；后三种是服务端电脑（AC5-2 起）。
 */
export const COMPUTER_ISOLATIONS = ['host', 'sandbox', 'container', 'gvisor', 'microvm'] as const;
export type ComputerIsolation = (typeof COMPUTER_ISOLATIONS)[number];
/** 执行器自己报得出的隔离程度（microvm：K8s 上的 Kata，AC5-3） */
export const COMPUTER_EXECUTOR_ISOLATIONS = [
  'host',
  'sandbox',
  'container',
  'gvisor',
  'microvm',
] as const;

/**
 * 电脑在哪个状态。成员自己的电脑只有在线、离线、移除；服务端电脑（AC5-2）：要用时排队（`queued`，槽位满了就
 * 一直排着）→ 环境控制器起它（`starting`）→ 执行器连上（`online`）；执行器掉了是 `offline`；没人用了休眠
 * （`suspended`，只留磁盘）；回收或用完即毁是 `removed`
 */
export const COMPUTER_STATES = [
  'queued',
  'starting',
  'online',
  'offline',
  'suspended',
  'removed',
] as const;
export type ComputerState = (typeof COMPUTER_STATES)[number];

/** 电脑是谁提供的（§16.8）：成员自己的电脑、团队执行器、Docker、K8s；firecracker 是二期 */
export const COMPUTER_PROVIDERS = ['local-host', 'runner', 'docker', 'k8s'] as const;
export type ComputerProvider = (typeof COMPUTER_PROVIDERS)[number];

// ---------- 数据面（执行器协议） ----------

/** 设备证明签的是这句话；`ts` 是毫秒，网关只认前后一分钟内的 */
export const computerProofText = (envId: string, ts: number) =>
  `cloudcraft computer ${envId} ${ts}`;

export const ComputerEnrollRequest = Type.Object({
  code: Type.String({ minLength: 1, maxLength: 2000 }),
  /** ed25519 公钥，SPKI DER 的 base64 */
  public_key: Type.String({ minLength: 1, maxLength: 200 }),
  /**
   * 这台电脑能隔离到什么程度：成员的电脑有系统沙箱是 sandbox，没有是 host；服务端电脑由环境控制器定、执行器
   * 照着报（登记时服务端不按它改）
   */
  isolation: Type.Enum(COMPUTER_EXECUTOR_ISOLATIONS),
});
export type ComputerEnrollRequest = Static<typeof ComputerEnrollRequest>;
export const ComputerEnrollAnswer = Type.Object({
  env_id: Type.String({ format: 'uuid' }),
  workspace_id: Type.String({ format: 'uuid' }),
});
export type ComputerEnrollAnswer = Static<typeof ComputerEnrollAnswer>;

/** 「连上我的电脑」：把这串码交给电脑上的执行器，10 分钟内有效、用一次 */
export const ComputerDeviceCode = Type.Object({
  code: Type.String(),
  expires_at: Type.String({ format: 'date-time' }),
});
export type ComputerDeviceCode = Static<typeof ComputerDeviceCode>;

export const ComputerSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  kind: Type.Enum(AI_ENV_KINDS),
  provider: Type.Enum(COMPUTER_PROVIDERS),
  state: Type.Enum(COMPUTER_STATES),
  isolation: Type.Enum(COMPUTER_ISOLATIONS),
  executor_version: Type.Union([Type.String(), Type.Null()]),
  last_active_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});
export type ComputerSummary = Static<typeof ComputerSummary>;
export const ComputerList = Type.Object({ items: Type.Array(ComputerSummary) });
export type ComputerList = Static<typeof ComputerList>;

const Proof = Type.Object({ ts: Type.Integer(), sig: Type.String({ maxLength: 200 }) });

/** 执行器连上后的第一句（§16.8 env.hello）：拿设备钥匙签一句带时间的话，证明自己是登记过的那台 */
export const ComputerHello = Type.Object({
  type: Type.Literal('hello'),
  env_id: Type.String({ format: 'uuid' }),
  public_key: Type.String({ minLength: 1, maxLength: 200 }),
  proof: Proof,
  executor_version: Type.String({ maxLength: 64 }),
  protocol: Type.Tuple([Type.Integer(), Type.Integer()]),
  isolation: Type.Enum(COMPUTER_EXECUTOR_ISOLATIONS),
  platform: Type.String({ maxLength: 64 }),
});
export type ComputerHello = Static<typeof ComputerHello>;
export interface ComputerWelcome {
  type: 'welcome';
  protocol: number;
  /** 这之前再签一次证明（`refresh`），否则网关断开（§16.8 每 15 分钟换一次） */
  refresh_before: number;
  /**
   * 成员登记的本机、用隔离工作区时（AC5-4c）：隔离区里的命令出网经 `egress` 通道到出口代理，只信它的 CA；
   * env 是带密钥的规则的占位符（变量名 → 占位符），和服务端电脑一样由出口代理换成真值
   */
  egress?: { ca_pem: string; env: Record<string, string> };
}

/**
 * 命令出网都经出口代理、只信它的 CA 时的环境变量（服务端电脑经中继，本机隔离工作区经执行器开的本机出口）：
 * 常见工具认的代理变量和 CA 变量
 */
export function egressRunEnv(proxy: string, caFile: string): Record<string, string> {
  return {
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    SSL_CERT_FILE: caFile,
    NODE_EXTRA_CA_CERTS: caFile,
    CURL_CA_BUNDLE: caFile,
    REQUESTS_CA_BUNDLE: caFile,
    GIT_SSL_CAINFO: caFile,
    NPM_CONFIG_CAFILE: caFile,
    PIP_CERT: caFile,
  };
}

/** 出网通道的第一句：和 hello 一样拿设备钥匙签一句带时间的话 */
export const ComputerEgressHello = Type.Object({
  type: Type.Literal('egress'),
  env_id: Type.String({ format: 'uuid' }),
  public_key: Type.String({ minLength: 1, maxLength: 200 }),
  proof: Proof,
});
export type ComputerEgressHello = Static<typeof ComputerEgressHello>;
/** 团队执行器上的电脑出网通道的第一句（AC8c）：执行器拿自己的凭据和服务端发给中继的令牌，网关核对后转给出口代理 */
export const RunnerEgressHello = Type.Object({
  type: Type.Literal('runner_egress'),
  runner_id: Type.String({ format: 'uuid' }),
  secret: Type.String({ minLength: 20, maxLength: 200 }),
  token: Type.String({ minLength: 1, maxLength: 2000 }),
});
export type RunnerEgressHello = Static<typeof RunnerEgressHello>;
/** 网关接通出口代理后回的一句；之后只传字节 */
export const COMPUTER_EGRESS_READY = 'ready';
export const ComputerRefresh = Type.Object({ type: Type.Literal('refresh'), proof: Proof });
export type ComputerRefresh = Static<typeof ComputerRefresh>;

/** 网关断开执行器时的关闭码 */
export const COMPUTER_CLOSE = {
  /** 认不出、证明不对：别重连，重新登记 */
  unauthorized: 4401,
  /** 电脑被移除了：别重连 */
  removed: 4403,
  /** 到点没换证明 */
  stale: 4408,
  /** 协议版本对不上：升级执行器 */
  protocol: 4426,
} as const;

/** 网关下发的命令 */
export interface ComputerCommand {
  type: 'call';
  id: number;
  method: ComputerMethod;
  params: Record<string, unknown>;
}
/** 执行器的回答（拼好以后） */
export interface ComputerReply {
  id: number;
  result?: unknown;
  error?: { code: ComputerErrorCode; message: string };
}
/** 回答按 JSON 文本切成段发：网关收的每一帧都有上限（RUNNER_FRAME_LIMIT） */
export const ComputerReplyPart = Type.Object({
  type: Type.Literal('reply'),
  id: Type.Integer(),
  part: Type.Integer({ minimum: 0 }),
  parts: Type.Integer({ minimum: 1, maximum: 256 }),
  data: Type.String({ maxLength: 48 * 1024 }),
});
export type ComputerReplyPart = Static<typeof ComputerReplyPart>;
/** 一段最多多少个字符；转成 UTF-8 再加上帧头也在帧上限以内 */
export const COMPUTER_PART_CHARS = 16 * 1024;

export const COMPUTER_METHODS = [
  'process.start',
  'process.read',
  'process.signal',
  'fs.read',
  'fs.list',
  'fs.search',
  'fs.write',
  'fs.edit',
  'browser.open',
  'browser.snapshot',
  'browser.act',
  'view.frame',
  'view.input',
  'git.push',
] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];

export const COMPUTER_ERRORS = [
  'not_found',
  'outside_workspace',
  'changed',
  'not_unique',
  'too_large',
  'bad_request',
  'failed',
  /** 这台电脑上找不到能用的浏览器 */
  'no_browser',
] as const;
export type ComputerErrorCode = (typeof COMPUTER_ERRORS)[number];

/**
 * 成员自己电脑上的任务工作区（AC6-7f，§16.2 D4「本机代码目录的任务」）：命令和文件调用都可以带上这两项。`scope`
 * 是工作目录下这个任务自己的文件夹，带了就只在它里面读写，进程只能写它、读不到工作目录里别的；`sources` 是任务
 * 从哪些代码目录检出（绝对路径），进程能读、不能写
 */
export interface ComputerScope {
  scope?: string;
  sources?: string[];
}
/** 任务文件夹的写法：`tasks/` 加任务编号 */
export const COMPUTER_TASK_SCOPE = /^tasks\/[0-9a-f-]{36}$/;

/**
 * 把任务文件夹里暂存仓库（`from`，相对任务文件夹）的任务分支推回代码目录（`to`）：执行器在沙箱外做，推之前按
 * `policy` 查（只推任务分支、只快进、不碰 CI 路径），推了、拒了都回给服务端记账
 */
export interface GitPushParams extends ComputerScope {
  call_id: string;
  from: string;
  to: string;
  branch: string;
  policy: { branches: string[]; ci_paths: string[] };
}
export interface GitPushResult {
  /** 暂存仓库里没有这条分支：什么都没推 */
  update: { ref: string; old: string; new: string } | null;
  refused?: {
    reason: 'tag' | 'not_task_branch' | 'delete' | 'force' | 'ci_path';
    paths?: string[];
  };
}

/** 起一个进程；`call_id` 相同的再来一次不起第二个，回的还是第一次那个 */
export interface ProcessStartParams {
  call_id: string;
  /** 交给 sh -c */
  command: string;
  /** 相对工作目录 */
  cwd?: string;
  timeout_ms: number;
}
export interface ProcessStartResult {
  /** 这一次才起的；false：这个编号早起过了 */
  started: boolean;
}
export interface ProcessReadParams {
  call_id: string;
  after_offset?: number;
  /** 没有新输出、也没结束时最多等这么久 */
  wait_ms?: number;
}
export interface ProcessReadResult {
  /** 下次从这里接着读 */
  offset: number;
  data: string;
  /** 还有没读完的 */
  more: boolean;
  exited?: { code: number | null; signal: string | null; timed_out: boolean };
}
export interface ProcessSignalParams {
  call_id: string;
  signal: 'TERM' | 'KILL';
  /** TERM 之后过了这么久还没结束就强行结束；不写就只发这一次 */
  kill_after_ms?: number;
}

export interface FsEntry {
  name: string;
  kind: 'file' | 'dir' | 'link' | 'other';
  size: number;
}
/** 读文件：从第几行读（从 1 数，不写就从头）、最多几行；一次给不完的只给前面的整行 */
export interface FsReadParams {
  path: string;
  from_line?: number;
  max_lines?: number;
}
export interface FsReadResult {
  content: string;
  /** 整个文件的 */
  sha256: string;
  size: number;
  /** 文件一共几行（末尾的换行不多算一行） */
  lines: number;
  /** 给到第几行；比 `lines` 小就是后面还有 */
  last_line: number;
  /** 最后给的那行太长，只给了开头 */
  cut: boolean;
}
export interface FsSearchHit {
  path: string;
  line: number;
  text: string;
}
/** 写文件：`expected_sha256` 给了就只在文件还是那个样子时写，没给就覆盖；新文件给空串 */
export interface FsWriteParams {
  call_id: string;
  path: string;
  content: string;
  expected_sha256?: string;
}
/** 改文件：每个 `old` 在改之前的文件里必须正好出现一次、互不重叠；有一处不行就都不改 */
export interface FsEditParams {
  call_id: string;
  path: string;
  edits: { old: string; new: string }[];
}
export interface FsWriteResult {
  sha256: string;
  size: number;
  /** 比写之前多了几行、少了几行（按行比，任务详情的「代码改动」用） */
  added: number;
  removed: number;
}

// ---------- 浏览器、画面和接手（§16.8，AC5-4） ----------
// 电脑里一个无头浏览器，执行器开、关它；AI 看无障碍快照、按编号操作。画面按帧取：拿上次那帧的序号来问，有新
// 的才回（最多等一会儿）。有人接手时（`human_takeover` 租约）AI 的电脑工具停下等着，键盘鼠标由网关转给浏览器。

/** 浏览器的视口；画面帧也是这个大小 */
export const COMPUTER_VIEWPORT = { width: 1280, height: 800 } as const;

export interface BrowserOpenParams {
  call_id: string;
  url: string;
}
export interface BrowserPage {
  url: string;
  title: string;
  /** 主文档的 HTTP 状态；没打开成是 0 */
  status: number;
}
export interface BrowserSnapshotResult {
  url: string;
  title: string;
  /** 无障碍快照，元素带 `[ref=e12]` 这样的编号 */
  snapshot: string;
  /** 比上限长，后面截掉了 */
  truncated: boolean;
}
export const BROWSER_ACTIONS = ['click', 'fill', 'select', 'press'] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];
export interface BrowserActParams {
  call_id: string;
  ref: string;
  action: BrowserAction;
  /** fill / select 的值，press 的键名（Enter、Tab…） */
  value?: string;
}
export interface BrowserActResult {
  url: string;
  title: string;
  /** 编号没找到（页面变了），要重新看一眼 */
  missing?: boolean;
}

/** 视口里的一块，按视口宽高的比例（0～1） */
export const ViewBox = Type.Object({
  x: Type.Number(),
  y: Type.Number(),
  w: Type.Number(),
  h: Type.Number(),
});
export type ViewBox = Static<typeof ViewBox>;

export interface ViewFrameParams {
  /** 上次拿到的帧序号；有比它新的才回 */
  after?: number;
  wait_ms?: number;
}
export interface ViewFrameResult {
  /** 0：浏览器还没开 */
  seq: number;
  /** JPEG 的 base64；没开时是空串 */
  image: string;
  url: string;
  title: string;
  /** AI 刚操作过的地方（几秒内），画面上画一个圈 */
  ai_point: ViewBox | null;
  /** AI 最近半分钟里用过这个浏览器 */
  ai_active: boolean;
}

export const VIEW_INPUT_KINDS = ['click', 'wheel', 'key', 'text'] as const;
/** 接手的人在画面上的一下操作；坐标按视口宽高的比例 */
export const ViewInput = Type.Object({
  kind: Type.Enum(VIEW_INPUT_KINDS),
  x: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  y: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  /** wheel：往下滚多少像素（负数往上） */
  delta_y: Type.Optional(Type.Number({ minimum: -5000, maximum: 5000 })),
  /** key：键名（Enter、Backspace、ArrowDown…）；text：打的字 */
  key: Type.Optional(Type.String({ maxLength: 32 })),
  text: Type.Optional(Type.String({ maxLength: 2000 })),
});
export type ViewInput = Static<typeof ViewInput>;

/** 看画面：这台电脑现在谁在操作 */
export const COMPUTER_VIEW_HOLDERS = ['none', 'ai', 'human'] as const;
export const ComputerView = Type.Object({
  env_id: Type.String({ format: 'uuid' }),
  state: Type.Enum(COMPUTER_STATES),
  seq: Type.Integer({ minimum: 0 }),
  image: Type.String(),
  url: Type.String(),
  title: Type.String(),
  ai_point: Type.Union([ViewBox, Type.Null()]),
  holder: Type.Enum(COMPUTER_VIEW_HOLDERS),
  /** 有人接手：谁、从什么时候起；只有接手的人能操作 */
  takeover: Type.Union([
    Type.Object({
      user_id: Type.String({ format: 'uuid' }),
      since: Type.String({ format: 'date-time' }),
      mine: Type.Boolean(),
    }),
    Type.Null(),
  ]),
});
export type ComputerView = Static<typeof ComputerView>;

export const ComputerViewQuery = Type.Object({
  after: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type ComputerViewQuery = Static<typeof ComputerViewQuery>;

/** 接手要定期再说一次（续租约），不说了到点自动交还；交还时要跟 AI 说的话照常发消息（插话） */
export const COMPUTER_TAKEOVER_MS = 60_000;
