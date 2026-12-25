// 服务端电脑的出网规则（docs/06 §16.2 D9、§16.13，AC4d-3）：任务工作区、草稿沙箱默认不能出网（任务工作区能读项目的测试环境），个人电脑放行公网、
// 拦私网和云元数据，验证环境一律不能出网。规则按「主机 + 路径前缀」放行；带密钥的规则让电脑里只有一个占位符，出口
// 代理只对这条规则的请求在请求头里换成真值，并记下来。
import { Type, type Static } from 'typebox';

const closed = { additionalProperties: false } as const;

/** 规则能用在哪几种服务端电脑上（验证环境不能出网，不在其中） */
export const AI_EGRESS_KINDS = ['task', 'scratch', 'personal'] as const;
export type AiEgressKind = (typeof AI_EGRESS_KINDS)[number];
/** one of them, named so the clients get one type for it */
export const AiEgressKindSchema = Type.Enum(AI_EGRESS_KINDS);

/** 电脑里的命令要用的这几个变量由系统给，不能拿来放占位符 */
export const AI_EGRESS_RESERVED_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'GIT_SSL_CAINFO',
  'NPM_CONFIG_CAFILE',
  'PIP_CERT',
] as const;

export const AI_EGRESS_DEFAULT_UPLOAD_MB = 20;

/** a host name or address, lower case, with a port or without (then 443 and 80) */
export const EgressHost = Type.String({
  pattern: '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$',
  maxLength: 260,
});
const Host = EgressHost;
const PathPrefix = Type.String({ pattern: '^/', maxLength: 500 });
const EnvName = Type.String({ pattern: '^[A-Za-z_][A-Za-z0-9_]*$', maxLength: 64 });

export const AiEgressRule = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    /** 精确主机，可带端口；不带端口指 443 和 80 */
    host: Host,
    path_prefix: PathPrefix,
    /** false：只能读（GET、HEAD、OPTIONS） */
    write: Type.Boolean(),
    kinds: Type.Array(AiEgressKindSchema, { minItems: 1, uniqueItems: true }),
    /** 带密钥：电脑里这个变量是占位符；hint 是真值的末四位 */
    secret: Type.Union([
      Type.Object(
        {
          env: EnvName,
          hint: Type.String(),
          /** 谁、哪天填的这个值 */
          set_by_name: Type.Union([Type.String(), Type.Null()]),
          set_at: Type.Union([Type.String(), Type.Null()]),
          /** 这周换上了几次 */
          week_uses: Type.Integer(),
        },
        closed,
      ),
      Type.Null(),
    ]),
    note: Type.String({ maxLength: 200 }),
  },
  closed,
);
export type AiEgressRule = Static<typeof AiEgressRule>;

/** 出口代理记下的：secret 换了真值放行；blocked 拦下；code_host_write 本人打开后往代码仓库网站写 */
export const AI_EGRESS_OUTCOMES = ['secret', 'blocked', 'code_host_write'] as const;
export type AiEgressOutcome = (typeof AI_EGRESS_OUTCOMES)[number];

export const AiEgressEvent = Type.Object({
  id: Type.String(),
  computer_kind: Type.String(),
  /** 哪台电脑：任务工作区、验证环境给单号，草稿沙箱、个人电脑给主人 */
  computer_ticket: Type.Union([Type.String(), Type.Null()]),
  computer_owner: Type.Union([Type.String(), Type.Null()]),
  method: Type.String(),
  host: Type.String(),
  path: Type.String(),
  outcome: Type.Enum(AI_EGRESS_OUTCOMES),
  /** 拦下的原因（egress.*） */
  reason: Type.Union([Type.String(), Type.Null()]),
  reason_text: Type.Union([Type.String(), Type.Null()]),
  /** 换上的或带着替身的密钥变量名 */
  secret_env: Type.Union([Type.String(), Type.Null()]),
  /** 上传超过上限时这次要传多少字节 */
  upload_bytes: Type.Union([Type.Integer(), Type.Null()]),
  at: Type.String(),
});
export type AiEgressEvent = Static<typeof AiEgressEvent>;

export const AiEgressView = Type.Object({
  rev: Type.Integer(),
  can_edit: Type.Boolean(),
  rules: Type.Array(AiEgressRule),
  /** 一次请求最多带多少上传 */
  upload_limit_mb: Type.Integer(),
  /** 这周换上真值、拦下各几次 */
  week: Type.Object({ secret: Type.Integer(), blocked: Type.Integer() }),
  /** 最近记下的，新的在前 */
  recent: Type.Array(AiEgressEvent),
});
export type AiEgressView = Static<typeof AiEgressView>;

/** 改规则：整张表一起交；带密钥的规则不给 secret_value 时沿用这条规则原来的真值 */
export const UpdateAiEgressRequest = Type.Object(
  {
    rev: Type.Integer(),
    upload_limit_mb: Type.Integer({ minimum: 1, maximum: 2048 }),
    rules: Type.Array(
      Type.Object(
        {
          id: Type.Optional(Type.String({ format: 'uuid' })),
          host: Host,
          path_prefix: PathPrefix,
          write: Type.Boolean(),
          kinds: Type.Array(AiEgressKindSchema, { minItems: 1, uniqueItems: true }),
          secret_env: Type.Union([EnvName, Type.Null()]),
          secret_value: Type.Optional(Type.String({ minLength: 1, maxLength: 8192 })),
          note: Type.String({ maxLength: 200 }),
        },
        closed,
      ),
      { maxItems: 200 },
    ),
  },
  closed,
);
export type UpdateAiEgressRequest = Static<typeof UpdateAiEgressRequest>;

/** 出网记录抽屉：最近 30 天，按换上密钥 / 拦下筛 */
/** 出网记录's two kinds to look at alone */
export const AiEgressLogFilter = Type.Enum(['secret', 'blocked']);

export const AiEgressEventQuery = Type.Object(
  {
    outcome: Type.Optional(AiEgressLogFilter),
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  closed,
);
export type AiEgressEventQuery = Static<typeof AiEgressEventQuery>;

export const AiEgressEventList = Type.Object({
  items: Type.Array(AiEgressEvent),
  counts: Type.Object({ all: Type.Integer(), secret: Type.Integer(), blocked: Type.Integer() }),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type AiEgressEventList = Static<typeof AiEgressEventList>;
