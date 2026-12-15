// 服务端电脑的出网规则（docs/06 §16.2 D9、§16.13，AC4d-3）：任务工作区、草稿沙箱默认不能出网，个人电脑放行公网、
// 拦私网和云元数据，验证环境一律不能出网。规则按「主机 + 路径前缀」放行；带密钥的规则让电脑里只有一个占位符，出口
// 代理只对这条规则的请求在请求头里换成真值，并记下来。
import { Type, type Static } from 'typebox';

const closed = { additionalProperties: false } as const;

/** 规则能用在哪几种服务端电脑上（验证环境不能出网，不在其中） */
export const AI_EGRESS_KINDS = ['task', 'scratch', 'personal'] as const;
export type AiEgressKind = (typeof AI_EGRESS_KINDS)[number];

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
    kinds: Type.Array(Type.Enum(AI_EGRESS_KINDS), { minItems: 1, uniqueItems: true }),
    /** 带密钥：电脑里这个变量是占位符；hint 是真值的末四位 */
    secret: Type.Union([Type.Object({ env: EnvName, hint: Type.String() }, closed), Type.Null()]),
    note: Type.String({ maxLength: 200 }),
  },
  closed,
);
export type AiEgressRule = Static<typeof AiEgressRule>;

export const AiEgressEvent = Type.Object({
  id: Type.String(),
  computer_kind: Type.String(),
  method: Type.String(),
  host: Type.String(),
  path: Type.String(),
  /** secret：换了真值放行；blocked：拦下 */
  outcome: Type.Union([Type.Literal('secret'), Type.Literal('blocked')]),
  /** 拦下的原因（egress.*） */
  reason: Type.Union([Type.String(), Type.Null()]),
  reason_text: Type.Union([Type.String(), Type.Null()]),
  at: Type.String(),
});
export type AiEgressEvent = Static<typeof AiEgressEvent>;

export const AiEgressView = Type.Object({
  rev: Type.Integer(),
  can_edit: Type.Boolean(),
  rules: Type.Array(AiEgressRule),
  /** 一次请求最多带多少上传 */
  upload_limit_mb: Type.Integer(),
  /** 最近记下的（换了真值的和拦下的），新的在前 */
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
          kinds: Type.Array(Type.Enum(AI_EGRESS_KINDS), { minItems: 1, uniqueItems: true }),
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
