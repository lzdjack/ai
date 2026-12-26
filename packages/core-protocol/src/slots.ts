// Slots of the core (docs/06 §12.5): what a service may do for the core instead of the core's own
// minimal implementation. A tool of an MCP service fills one by naming it in `_meta["cloudcraft/slot"]`
// (SLOT_META); it still has to be ticked by an admin like any other tool. A repository bound to a
// service has its code slots called on that service; whatever the service does not fill, and every
// repository not bound to one, goes to the core's own implementation (kernel Git, command release).
// Arguments and results are the code-source connector's, written as JSON (structuredContent). A slot
// name carries its version, so fields can be added later without breaking older services.
import { Type, type Static } from 'typebox';
import type { SlotResult } from '@cloudcraft/slot-contract';

// The contract itself is its own package, the one a service needs (06 §12.5).
export {
  ArtifactLink,
  CALL_META,
  CAPABILITY_META,
  MANIFEST_URI,
  VIEW_META,
  EVENT_META,
  CONNECTION_META,
  CONNECTOR_META,
  CONTRACT_VERSION,
  COMMENT_ERROR_FIELD,
  COMMENT_ERRORS,
  Connection,
  ConnectorType,
  PluginRecommend,
  MERGE_REFUSAL_FIELD,
  MERGE_REFUSALS,
  REQUIRED_SLOTS,
  ROLLBACK_SLOTS,
  SLOTS,
  SLOT_SCHEMAS,
  fillTemplate,
  isSlot,
  type CommentErrorCode,
  type Slot as ServiceSlot,
  type SlotArgs,
  type SlotResult,
} from '@cloudcraft/slot-contract';

/** The core's own implementations, as connector plugin ids: no vendor in them, never a plugin. */
export const KERNEL_GIT = 'kernel.git';
export const KERNEL_COMMAND = 'kernel.command';
/** 本机代码目录 (M3k): folders on the computer a personal space's desktop client runs on */
export const KERNEL_LOCAL = 'kernel.local';
export const KERNEL_CONNECTORS = [KERNEL_GIT, KERNEL_COMMAND, KERNEL_LOCAL] as const;
export const isKernelConnector = (id: string) =>
  (KERNEL_CONNECTORS as readonly string[]).includes(id);

/** What a repository bound to a service may have done there (M2u-1). */
export const CODE_SLOTS = [
  'code.git_access@1',
  'code.list_branches@1',
  'code.branch_head@1',
  'code.is_ancestor@1',
  'code.open_mr@1',
  'code.get_mr@1',
  'code.merge@1',
  'code.close_mr@1',
  'code.delete_branch@1',
  'code.search@1',
] as const;
export type CodeSlot = (typeof CODE_SLOTS)[number];

/** A service a repository can be bound to must give the Bot a way to the code. */
export const REQUIRED_CODE_SLOT: CodeSlot = 'code.git_access@1';

/** Looking in a server's log (06 §16.23.1 第 5、6 条): a service's own logs, no code involved. */
export const LOG_SLOTS = ['logs.search@1'] as const;
export type LogSlot = (typeof LOG_SLOTS)[number];

/**
 * Log files on an executor's computer (06 §16.23.1 第 7 条): the calls down its tunnel go by this name.
 * It is no connector: a log is added in the project's settings, never as a connection.
 */
export const KERNEL_LOGS = 'kernel.logs';

export type GitAccess = SlotResult<'code.git_access@1'>;

// ---------- the kernel connectors' settings ----------

/** kernel.git: one Git repository by address, or a repository of a service the core is bound to. */
export const KernelGitConfig = Type.Object({
  /** the repository's address; bound to a service, the one its code.git_access gave last */
  url: Type.Optional(Type.String({ pattern: '^https?://', maxLength: 500 })),
  /** null / absent: the core does everything itself */
  service: Type.Optional(
    Type.Union([
      Type.Object({
        module_id: Type.String({ minLength: 1, maxLength: 100 }),
        repo: Type.String({ minLength: 1, maxLength: 300 }),
      }),
      Type.Null(),
    ]),
  ),
});
export type KernelGitConfig = Static<typeof KernelGitConfig>;
export const KernelGitAuth = Type.Object({
  token: Type.Optional(Type.String({ maxLength: 2000 })),
  /** the user name sent with the token over HTTP; most Git servers take any */
  username: Type.Optional(Type.String({ maxLength: 100 })),
});

/**
 * kernel.local (M3k): Git repositories in folders of one computer, read and merged there by its Bot
 * executor (the server calls it through the executor's tunnel). Only a personal space has one, with its
 * owner's own executor; the executor works only in folders picked on that computer.
 */
export const KernelLocalConfig = Type.Object({
  /** the Bot executor of the computer the folders are on */
  runner_id: Type.String({ minLength: 1, maxLength: 64 }),
  /** that computer's name, to say where the folders are */
  computer: Type.String({ minLength: 1, maxLength: 100 }),
  /** absolute paths on that computer: repositories, or folders with repositories in them */
  roots: Type.Array(Type.String({ minLength: 1, maxLength: 1000 }), { minItems: 1, maxItems: 50 }),
});
export type KernelLocalConfig = Static<typeof KernelLocalConfig>;

/** A Git repository found in a picked folder. */
export interface LocalRepo {
  /** absolute path on that computer */
  path: string;
  name: string;
  /** the branch checked out there; null when detached */
  branch: string | null;
  /** when its last commit was made (ISO); null for a repository without commits */
  last_commit_at: string | null;
}
/** A picked folder and the repositories in it: itself when it is one, else those inside it. */
export interface LocalFolder {
  root: string;
  repos: LocalRepo[];
}

/**
 * kernel.command: where one repository is released by its own commands. The build is the repository's
 * build command; each environment has its deploy command, run in the repository's root after the build;
 * an environment without one is not released to.
 */
export const KernelCommandTarget = Type.Object({
  /** environment code → its deploy command */
  deploy: Type.Record(
    Type.String({ maxLength: 50 }),
    Type.String({ minLength: 1, maxLength: 1000 }),
    {
      default: {},
    },
  ),
  timeout_minutes: Type.Integer({ minimum: 1, maximum: 240, default: 30 }),
});
export type KernelCommandTarget = Static<typeof KernelCommandTarget>;

// ---------- API: a repository's code source (设置 → 项目 → 代码来源) ----------

/** Where one repository's code is: an address the core's own Git reaches, or a bound service. */
export const SetCodeSourceRequest = Type.Union([
  Type.Object({
    kind: Type.Literal('git'),
    url: Type.String({ pattern: '^https?://', maxLength: 500 }),
    /** absent: keep the token there is */
    token: Type.Optional(Type.String({ maxLength: 2000 })),
    username: Type.Optional(Type.String({ maxLength: 100 })),
  }),
  Type.Object({
    kind: Type.Literal('service'),
    module_id: Type.String({ minLength: 1, maxLength: 100 }),
    repo: Type.String({ minLength: 1, maxLength: 300 }),
  }),
]);
export type SetCodeSourceRequest = Static<typeof SetCodeSourceRequest>;

/** A connection tried now: how many branches it read, or why it could not. */
export const CodeSourceCheck = Type.Object({
  ok: Type.Boolean(),
  branches: Type.Union([Type.Integer(), Type.Null()]),
  error: Type.Union([Type.String(), Type.Null()]),
  checked_at: Type.String(),
});
export type CodeSourceCheck = Static<typeof CodeSourceCheck>;

/** A workspace's own service a repository can be bound to, with the code slots it fills. */
export const CodeService = Type.Object({
  module_id: Type.String(),
  name: Type.String(),
  /** one account for everybody, or none */
  who: Type.Union([Type.Literal('shared'), Type.Literal('none')]),
  slots: Type.Array(Type.String()),
});
export type CodeService = Static<typeof CodeService>;
