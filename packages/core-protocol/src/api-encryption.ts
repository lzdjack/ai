// 数据加密 (docs/06 §2.10 end-to-end tier, docs/02「零知识恢复与端到端加密」, M3r): the workspace key,
// its holders and the executors holding it. Everything secret here is sealed on a client; the server
// only stores and hands out what it can't open.
import { Type, type Static } from 'typebox';
import { CredentialEnvelope } from './connectors.ts';

const Uuid = Type.String({ format: 'uuid' });
const Key = Type.String({ minLength: 40, maxLength: 200 });
/** a private key wrapped with a recovery code (e2e.ts wrapWithCode) */
const CodeWrapped = Type.String({ minLength: 40, maxLength: 2000 });

export const EncryptionMode = Type.Union([Type.Literal('platform'), Type.Literal('e2e')]);
export type EncryptionMode = Static<typeof EncryptionMode>;

export const EncryptionHolder = Type.Object({
  user_id: Uuid,
  name: Type.String(),
  email: Type.String(),
  /**
   * ready: has a copy of the workspace key; lost: their client found no key on the device it ran on;
   * awaiting_confirm: set their recovery code, waits for a holder; invited: has not yet
   */
  state: Type.Union([
    Type.Literal('ready'),
    Type.Literal('lost'),
    Type.Literal('awaiting_confirm'),
    Type.Literal('invited'),
  ]),
  /** their own key, once they made it: what a holder seals the workspace key to */
  public_key: Type.Union([Type.String(), Type.Null()]),
  since: Type.String({ format: 'date-time' }),
  /** state lost: since when */
  lost_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  /** who asked them to be one (a holder; whoever replaced the key, after a replacement) */
  invited_by: Type.String(),
});
export type EncryptionHolder = Static<typeof EncryptionHolder>;

export const EncryptionRunner = Type.Object({
  runner_id: Uuid,
  name: Type.String(),
  roles: Type.Array(Type.String()),
  online: Type.Boolean(),
  last_seen_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  registered_at: Type.String({ format: 'date-time' }),
  /** its current key: what its fingerprint is computed from and what the workspace key is sealed to */
  key_id: Type.Union([Uuid, Type.Null()]),
  public_key: Type.Union([Type.String(), Type.Null()]),
  /** granted: holds the live workspace key; waiting: a holder must check its fingerprint */
  state: Type.Union([Type.Literal('granted'), Type.Literal('waiting')]),
  /** the workspace key's mark on its key (e2e.ts vouch), checked before a new key is sealed to it */
  vouch: Type.Union([Type.String(), Type.Null()]),
});
export type EncryptionRunner = Static<typeof EncryptionRunner>;

/** The workspace key as the admin page shows it: its fingerprint is made from the public half. */
export const WorkspaceKeyInfo = Type.Object({
  id: Uuid,
  public_key: Type.String(),
  created_at: Type.String({ format: 'date-time' }),
  created_by: Type.String(),
  /** made when the key was replaced, not when 数据加密 was turned on */
  replaced: Type.Boolean(),
});
export type WorkspaceKeyInfo = Static<typeof WorkspaceKeyInfo>;

/** A plugin that needs a secret but doesn't run on the workspace's executors. */
export const PausedPlugin = Type.Object({ module_id: Type.String(), name: Type.String() });
export type PausedPlugin = Static<typeof PausedPlugin>;

/** The public half a client seals to. */
export const SealingKey = Type.Object({ id: Uuid, public_key: Type.String() });
export type SealingKey = Static<typeof SealingKey>;

export const EncryptionStatus = Type.Object({
  mode: EncryptionMode,
  /** the workspace owner: turns it on and off, invites and removes holders */
  can_manage: Type.Boolean(),
  /** the caller is a holder with a copy of the workspace key */
  am_holder: Type.Boolean(),
  workspace_key: Type.Union([WorkspaceKeyInfo, Type.Null()]),
  holders: Type.Array(EncryptionHolder),
  runners: Type.Array(EncryptionRunner),
  /**
   * plugins that need a secret but don't run on the workspace's executors: paused while it is on
   * (while off: the ones turning it on would pause)
   */
  paused_plugins: Type.Array(PausedPlugin),
  /** the accounts and tokens it applies to */
  secret_count: Type.Integer(),
});
export type EncryptionStatus = Static<typeof EncryptionStatus>;

/** What a client seals a new secret to: anyone in the workspace may read it. */
export const WorkspaceKey = Type.Object({
  mode: EncryptionMode,
  key: Type.Union([SealingKey, Type.Null()]),
});
export type WorkspaceKey = Static<typeof WorkspaceKey>;

/** Turning it on: the new workspace key, the first holder's own key and their copy of it. */
export const EnableEncryptionRequest = Type.Object({
  public_key: Key,
  holder_public_key: Key,
  holder_private_key: CodeWrapped,
  escrow: CredentialEnvelope,
});
export type EnableEncryptionRequest = Static<typeof EnableEncryptionRequest>;

/** A secret the platform stores sealed, as a holder reads it to reseal or hand back. */
export const SealedSecret = Type.Object({ id: Uuid, ciphertext: CredentialEnvelope });
export type SealedSecret = Static<typeof SealedSecret>;
export const SealedSecretList = Type.Object({ items: Type.Array(SealedSecret) });
export type SealedSecretList = Static<typeof SealedSecretList>;

/** Turning it off: every sealed secret, opened on the holder's computer. */
export const DisableEncryptionRequest = Type.Object({
  secrets: Type.Array(
    Type.Object({ id: Uuid, value: Type.Record(Type.String(), Type.Unknown()) }),
    { maxItems: 5000 },
  ),
});
export type DisableEncryptionRequest = Static<typeof DisableEncryptionRequest>;

export const InviteHolderRequest = Type.Object({ user_id: Uuid });
export type InviteHolderRequest = Static<typeof InviteHolderRequest>;

/**
 * The caller's own key as a holder: when invited, when they lost their recovery code (another holder
 * confirms them again), and when they replace their recovery code (`escrow`: they sealed the workspace
 * key to the new key themselves).
 */
export const HolderKeyRequest = Type.Object({
  public_key: Key,
  private_key: CodeWrapped,
  escrow: Type.Optional(CredentialEnvelope),
});
export type HolderKeyRequest = Static<typeof HolderKeyRequest>;

/** What the caller needs to recover on a new device. */
export const MyHolderKey = Type.Object({
  public_key: Type.String(),
  private_key: Type.String(),
  /** their copy of the live workspace key; null until a holder confirms them */
  escrow: Type.Union([CredentialEnvelope, Type.Null()]),
});
export type MyHolderKey = Static<typeof MyHolderKey>;

/** A holder seals the workspace key to an invited holder's key. */
export const ConfirmHolderRequest = Type.Object({ escrow: CredentialEnvelope });
export type ConfirmHolderRequest = Static<typeof ConfirmHolderRequest>;

/** A holder checked an executor's fingerprint and seals the workspace key to that key. */
export const GrantRunnerRequest = Type.Object({
  key_id: Uuid,
  envelope: CredentialEnvelope,
  vouch: Type.String({ maxLength: 100 }),
});
export type GrantRunnerRequest = Static<typeof GrantRunnerRequest>;

/** Replacing the workspace key: everything sealed to the old one, sealed again to the new one. */
export const RotateWorkspaceKeyRequest = Type.Object({
  public_key: Key,
  escrows: Type.Array(Type.Object({ user_id: Uuid, escrow: CredentialEnvelope })),
  /** the caller's own new key and recovery code */
  my_key: Type.Object({ public_key: Key, private_key: CodeWrapped }),
  runners: Type.Array(GrantRunnerRequest),
  secrets: Type.Array(SealedSecret, { maxItems: 5000 }),
});
export type RotateWorkspaceKeyRequest = Static<typeof RotateWorkspaceKeyRequest>;

/** Release executors a person may seal their own execution account to (个人执行账号). */
export const ReleaseRunnerKey = Type.Object({
  runner_id: Uuid,
  name: Type.String(),
  key_id: Uuid,
  public_key: Type.String(),
  online: Type.Boolean(),
});
export type ReleaseRunnerKey = Static<typeof ReleaseRunnerKey>;
export const ReleaseRunnerKeyList = Type.Object({ items: Type.Array(ReleaseRunnerKey) });
export type ReleaseRunnerKeyList = Static<typeof ReleaseRunnerKeyList>;

/**
 * A credential sealed on the client, in place of the credential itself in a request: to the
 * workspace key (`cloudcraft/sealed`), or for a personal account to release executors' keys
 * (`cloudcraft/runners`). `cloudcraft/hint` is the last 4 characters, shown as •••• 91d0.
 */
export const SEALED_HINT = 'cloudcraft/hint';
/**
 * The hint of a credential: the last 4 characters of its first value. Too short a value has none, nor
 * has a password: those characters are a good part of one a person chose, and maybe uses elsewhere.
 */
export function credentialHint(value: Record<string, unknown>): string {
  const [key, v] = Object.entries(value)[0] ?? [];
  const text = String(v ?? '');
  return key !== 'password' && text.length >= 8 ? text.slice(-4) : '';
}
export const SEALED_RUNNERS = 'cloudcraft/runners';
export const SealedToRunners = Type.Array(
  Type.Object({ key_id: Uuid, envelope: CredentialEnvelope }),
  { minItems: 1, maxItems: 20 },
);
export type SealedToRunners = Static<typeof SealedToRunners>;

/**
 * The runner's own sealed keys: its copy of the workspace key and the personal accounts sealed to it;
 * with who it is, for its fingerprint shown on its machine (cloudcraft-runner fingerprint).
 */
export const RunnerSealedKeys = Type.Object({
  runner: Type.Object({ name: Type.String(), workspace_name: Type.String() }),
  workspace_key: Type.Union([
    Type.Object({ id: Uuid, public_key: Type.String(), envelope: CredentialEnvelope }),
    Type.Null(),
  ]),
  personal: Type.Array(Type.Object({ secret_id: Uuid, envelope: CredentialEnvelope })),
});
export type RunnerSealedKeys = Static<typeof RunnerSealedKeys>;
