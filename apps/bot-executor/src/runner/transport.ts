// RunnerTransport client (docs/06 §5.3a). The executor never touches the database and opens no port:
// control calls go through the outbound tunnel (tunnel.ts), enrollment and files over HTTPS. A
// write-back is signed here with the runner's attest key.
import crypto from 'node:crypto';
import {
  RUNNER_PATHS,
  attestedBytes,
  type CompleteStepRequest,
  type CompleteStepResponse,
  type CredentialEnvelope,
  type FetchCredentialRequest,
  type GitAccessRequest,
  type ReportPushRequest,
  type RunnerGitAccess,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type RegisterRunnerRequest,
  type RegisterRunnerResponse,
  type UploadEvidenceRequest,
  type UploadArtifactRequest,
  type FetchArtifactRequest,
  type HeldLease,
  type CheckAncestryRequest,
  type MergeOnServerResult,
  type ProviderCallRequest,
  type ProviderCallResult,
  type RotateKeysRequest,
  type RunnerSealedKeys,
  type RotateKeysResponse,
  type CloseModelRoundRequest,
  type ModelRoundUsage,
  type OpenModelRoundRequest,
  type OpenModelRoundResponse,
} from '@cloudcraft/core-protocol';
import { tunnelClient, type PluginCall, type PluginReply } from './tunnel.ts';

/** A refused call; `code` is the server's ApiError code (e.g. runner.lease_lost). */
export class RunnerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RunnerApiError';
  }
}

/**
 * Who the executor is to cc-app. One object for the life of the process: rotation replaces its secret
 * and key in place.
 */
export interface RunnerCredentials {
  runnerId: string;
  secret: string;
  /** Ed25519 private key (pkcs8 PEM) its results are signed with */
  attestKey: string;
}

/** A write-back without its attestation; the transport signs it. */
export type UnsignedCompleteStep = Omit<CompleteStepRequest, 'attestation'>;

export function signCompleteStep(
  creds: RunnerCredentials,
  req: UnsignedCompleteStep,
): CompleteStepRequest {
  const digest = crypto.createHash('sha256').update(attestedBytes(req)).digest();
  const signature = crypto.sign(null, digest, creds.attestKey).toString('base64');
  return { ...req, attestation: { signature } };
}

export function runnerTransport(
  server: string,
  o: {
    /** the server closed the tunnel for good: the runner was unbound or its secret stopped working */
    onRefused?: (e: RunnerApiError) => void;
    /** a call to one of the plugin services this executor runs (M3t) */
    onPluginCall?: (call: PluginCall) => Promise<PluginReply>;
  } = {},
) {
  const tunnel = tunnelClient(server, o);
  async function call<T>(path: string, body: unknown, creds?: RunnerCredentials): Promise<T> {
    const r = await fetch(new URL(path, server), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(creds ? { authorization: `Runner ${creds.runnerId}:${creds.secret}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await r.json().catch(() => ({}))) as { code?: string; message?: string };
    if (!r.ok)
      throw new RunnerApiError(r.status, json.code ?? 'unknown', json.message ?? r.statusText);
    return json as T;
  }
  return {
    registerRunner: (req: RegisterRunnerRequest) =>
      call<RegisterRunnerResponse>(RUNNER_PATHS.registerRunner, req),
    uploadEvidence: (creds: RunnerCredentials, req: UploadEvidenceRequest) =>
      call<{ id: string }>(RUNNER_PATHS.uploadEvidence, req, creds),
    uploadArtifact: (creds: RunnerCredentials, req: UploadArtifactRequest) =>
      call<{ files: number }>(RUNNER_PATHS.uploadArtifact, req, creds),
    fetchArtifact: (creds: RunnerCredentials, req: FetchArtifactRequest) =>
      call<{ data_base64: string }>(RUNNER_PATHS.fetchArtifact, req, creds),
    heartbeatAndPoll: (creds: RunnerCredentials, req: HeartbeatRequest) =>
      tunnel.call<HeartbeatResponse>(creds, 'heartbeatAndPoll', req),
    completeRoundStep: (creds: RunnerCredentials, req: UnsignedCompleteStep) =>
      tunnel.call<CompleteStepResponse>(creds, 'completeRoundStep', signCompleteStep(creds, req)),
    fetchCredential: (creds: RunnerCredentials, req: FetchCredentialRequest) =>
      tunnel.call<CredentialEnvelope>(creds, 'fetchCredential', req),
    /** how to reach a repository of the held step: the Git proxy, or (数据加密) directly */
    fetchGitAccess: (creds: RunnerCredentials, req: GitAccessRequest) =>
      tunnel.call<RunnerGitAccess>(creds, 'fetchGitAccess', req),
    reportPush: (creds: RunnerCredentials, req: ReportPushRequest) =>
      tunnel.call<{ ok: true }>(creds, 'reportPush', req),
    fetchStepSecrets: (creds: RunnerCredentials, req: HeldLease) =>
      tunnel.call<CredentialEnvelope>(creds, 'fetchStepSecrets', req),
    checkAncestry: (creds: RunnerCredentials, req: CheckAncestryRequest) =>
      tunnel.call<{ is_ancestor: boolean }>(creds, 'checkAncestry', req),
    mergeOnServer: (creds: RunnerCredentials, req: HeldLease) =>
      tunnel.call<MergeOnServerResult>(creds, 'mergeOnServer', req),
    providerCall: (creds: RunnerCredentials, req: ProviderCallRequest) =>
      tunnel.call<ProviderCallResult>(creds, 'providerCall', req),
    /** its copy of the workspace key and the personal accounts sealed to it (数据加密, M3r) */
    sealedKeys: (creds: RunnerCredentials) =>
      tunnel.call<RunnerSealedKeys>(creds, 'sealedKeys', {}),
    rotateKeys: (creds: RunnerCredentials, req: RotateKeysRequest) =>
      tunnel.call<RotateKeysResponse>(creds, 'rotateKeys', req),
    // model rounds when no model proxy is beside this executor (M3j)
    openModelRound: (creds: RunnerCredentials, req: OpenModelRoundRequest) =>
      tunnel.call<OpenModelRoundResponse>(creds, 'openModelRound', req),
    closeModelRound: (creds: RunnerCredentials, req: CloseModelRoundRequest) =>
      tunnel.call<ModelRoundUsage>(creds, 'closeModelRound', req),
    /** whether cc-app accepts these credentials (a tunnel of their own, closed right after) */
    accepts: (creds: RunnerCredentials) => tunnel.accepts(creds),
    close: () => tunnel.close(),
  };
}

export type RunnerTransport = ReturnType<typeof runnerTransport>;
