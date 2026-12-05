// RunnerTransport client over HTTP (docs/06 §5.3a). The executor never touches the database.
import {
  RUNNER_PATHS,
  type CompleteStepRequest,
  type CompleteStepResponse,
  type CredentialEnvelope,
  type FetchCredentialRequest,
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
} from '@cloudcraft/core-protocol';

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

export interface RunnerCredentials {
  runnerId: string;
  secret: string;
}

export function httpTransport(server: string) {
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
    heartbeatAndPoll: (creds: RunnerCredentials, req: HeartbeatRequest) =>
      call<HeartbeatResponse>(RUNNER_PATHS.heartbeatAndPoll, req, creds),
    completeRoundStep: (creds: RunnerCredentials, req: CompleteStepRequest) =>
      call<CompleteStepResponse>(RUNNER_PATHS.completeRoundStep, req, creds),
    fetchCredential: (creds: RunnerCredentials, req: FetchCredentialRequest) =>
      call<CredentialEnvelope>(RUNNER_PATHS.fetchCredential, req, creds),
    uploadEvidence: (creds: RunnerCredentials, req: UploadEvidenceRequest) =>
      call<{ id: string }>(RUNNER_PATHS.uploadEvidence, req, creds),
    uploadArtifact: (creds: RunnerCredentials, req: UploadArtifactRequest) =>
      call<{ files: number }>(RUNNER_PATHS.uploadArtifact, req, creds),
    fetchArtifact: (creds: RunnerCredentials, req: FetchArtifactRequest) =>
      call<{ data_base64: string }>(RUNNER_PATHS.fetchArtifact, req, creds),
    fetchStepSecrets: (creds: RunnerCredentials, req: HeldLease) =>
      call<CredentialEnvelope>(RUNNER_PATHS.fetchStepSecrets, req, creds),
    checkAncestry: (creds: RunnerCredentials, req: CheckAncestryRequest) =>
      call<{ is_ancestor: boolean }>(RUNNER_PATHS.checkAncestry, req, creds),
    mergeOnServer: (creds: RunnerCredentials, req: HeldLease) =>
      call<MergeOnServerResult>(RUNNER_PATHS.mergeOnServer, req, creds),
    providerCall: (creds: RunnerCredentials, req: ProviderCallRequest) =>
      call<ProviderCallResult>(RUNNER_PATHS.providerCall, req, creds),
  };
}

export type RunnerTransport = ReturnType<typeof httpTransport>;
