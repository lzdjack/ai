// Slots of the core (docs/06 §12.5): what a service may do for the core instead of the core's own
// minimal implementation. A tool of an MCP service fills one by naming it in `_meta["cloudcraft/slot"]`
// (SLOT_META); it still has to be ticked by an admin like any other tool. A repository bound to a
// service has its code slots called on that service; whatever the service does not fill, and every
// repository not bound to one, goes to the core's own implementation (kernel Git, command release).
// Arguments and results are the code-source connector's, written as JSON (structuredContent). A slot
// name carries its version, so fields can be added later without breaking older services.
import { Type, type Static } from 'typebox';

/** The core's own implementations, as connector plugin ids: no vendor in them, never a plugin. */
export const KERNEL_GIT = 'kernel.git';
export const KERNEL_COMMAND = 'kernel.command';
export const KERNEL_CONNECTORS = [KERNEL_GIT, KERNEL_COMMAND] as const;
export const isKernelConnector = (id: string) =>
  (KERNEL_CONNECTORS as readonly string[]).includes(id);

export const CODE_SLOTS = [
  'code.git_access@1',
  'code.list_branches@1',
  'code.branch_head@1',
  'code.is_ancestor@1',
  'code.open_mr@1',
  'code.get_mr@1',
  'code.merge@1',
] as const;
export type CodeSlot = (typeof CODE_SLOTS)[number];
/** Defined for services to write against; bound from M2u-3 when the official integrations move. */
export const OTHER_SLOTS = ['tickets.pull@1', 'release.publish@1', 'release.rollback@1'] as const;
export const SLOTS = [...CODE_SLOTS, ...OTHER_SLOTS] as const;
export type Slot = (typeof SLOTS)[number];
export const isSlot = (s: string | null | undefined): s is Slot =>
  !!s && (SLOTS as readonly string[]).includes(s);

/** A service a repository can be bound to must give the Bot a way to the code. */
export const REQUIRED_CODE_SLOT: CodeSlot = 'code.git_access@1';

// ---------- arguments and results ----------

/** Every code slot is about one repository of the service, by its own path (`group/name`). */
const Repo = { repo: Type.String({ minLength: 1, maxLength: 300 }) };

/** code.git_access: a short-lived way to fetch and push, used by the Bot and by the core's merge. */
export const GitAccessArgs = Type.Object(Repo);
export const GitAccess = Type.Object({
  clone_url: Type.String({ pattern: '^https?://' }),
  /** sent over HTTP as Basic `username:token`; empty: none */
  token: Type.String(),
  /** most Git servers take any user name with a token; default `x` */
  username: Type.Optional(Type.String()),
  default_branch: Type.String(),
});
export type GitAccess = Static<typeof GitAccess>;

export const ListBranchesArgs = Type.Object({ ...Repo, search: Type.Optional(Type.String()) });
export const BranchList = Type.Object({
  items: Type.Array(
    Type.Object({
      name: Type.String(),
      commit: Type.String(),
      default: Type.Boolean(),
      protected: Type.Boolean(),
    }),
  ),
});

export const BranchHeadArgs = Type.Object({ ...Repo, branch: Type.String() });
export const BranchHead = Type.Object({ commit: Type.Union([Type.String(), Type.Null()]) });

export const IsAncestorArgs = Type.Object({
  ...Repo,
  ancestor: Type.String(),
  descendant: Type.String(),
});
export const IsAncestor = Type.Object({ is_ancestor: Type.Boolean() });

export const OpenMrArgs = Type.Object({
  ...Repo,
  source: Type.String(),
  target: Type.String(),
  title: Type.String(),
  description: Type.String(),
});
export const MrInfo = Type.Object({
  iid: Type.String(),
  state: Type.Union([Type.Literal('open'), Type.Literal('merged'), Type.Literal('closed')]),
  head_sha: Type.Union([Type.String(), Type.Null()]),
  merge_sha: Type.Union([Type.String(), Type.Null()]),
  web_url: Type.Union([Type.String(), Type.Null()]),
});
export const GetMrArgs = Type.Object({ ...Repo, iid: Type.String() });
/**
 * code.merge: with a merge commit, only if the source head is still expected_sha. Refusing, the
 * result is an error (`isError`) whose structuredContent `merge_refusal` says why (MergeRefusal).
 */
export const MergeArgs = Type.Object({
  ...Repo,
  iid: Type.String(),
  expected_sha: Type.String(),
  message: Type.String(),
});
export const MERGE_REFUSAL_FIELD = 'merge_refusal';

export const SLOT_ARGS = {
  'code.git_access@1': GitAccessArgs,
  'code.list_branches@1': ListBranchesArgs,
  'code.branch_head@1': BranchHeadArgs,
  'code.is_ancestor@1': IsAncestorArgs,
  'code.open_mr@1': OpenMrArgs,
  'code.get_mr@1': GetMrArgs,
  'code.merge@1': MergeArgs,
} as const;
export const SLOT_RESULTS = {
  'code.git_access@1': GitAccess,
  'code.list_branches@1': BranchList,
  'code.branch_head@1': BranchHead,
  'code.is_ancestor@1': IsAncestor,
  'code.open_mr@1': MrInfo,
  'code.get_mr@1': MrInfo,
  'code.merge@1': MrInfo,
} as const;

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
