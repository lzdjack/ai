// RunnerTransport (docs/06 §5.3a). Control calls go through the tunnel (runner-tunnel.ts); what is
// not a control frame stays HTTPS: enrollment, which carries its one-time token, and files, with
// `Authorization: Runner <runner_id>:<secret>`.
import fs from 'node:fs';
import {
  ARTIFACT_LIMIT,
  ProviderCallRequest,
  ProviderCallResult,
  CheckAncestryRequest,
  MergeOnServerResult,
  FetchArtifactRequest,
  HeldLease,
  UploadArtifactRequest,
  CompleteStepRequest,
  CompleteStepResponse,
  CredentialEnvelope,
  EVIDENCE_LIMIT,
  FetchCredentialRequest,
  HeartbeatRequest,
  HeartbeatResponse,
  RUNNER_FRAME_LIMIT,
  RUNNER_PATHS,
  RegisterRunnerRequest,
  RegisterRunnerResponse,
  RotateKeysRequest,
  RotateKeysResponse,
  UploadEvidenceRequest,
  type RunnerRpc,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Static, TSchema } from 'typebox';
import { RunnerAuthError, type Db } from '../db/client.ts';
import {
  completeRoundStep,
  heartbeatAndPoll,
  registerRunner,
  rotateKeys,
  type RunnerSettings,
  fetchCredential,
} from '../service/runner-service.ts';
import type { Notifications } from '../realtime/notifications.ts';
import { runnerTunnel, type RunnerAuth, type TunnelRpc } from './runner-tunnel.ts';
import { ARTIFACT_LINK_PATH, artifactOfLink, type LinkParts } from '../service/artifact-links.ts';
import { uploadEvidence } from '../service/evidence-service.ts';
import {
  checkAncestry,
  mergeOnServer,
  fetchArtifact,
  fetchStepSecrets,
  providerCall,
  uploadArtifact,
} from '../service/release-step-service.ts';
import type { SourceSettings } from '../service/source-service.ts';

const AUTH = /^Runner ([0-9a-f-]{36}):(\S+)$/;

function runnerAuth(req: FastifyRequest) {
  const m = AUTH.exec(req.headers.authorization ?? '');
  if (!m) throw new RunnerAuthError();
  return { runnerId: m[1]!, secret: m[2]! };
}

export function runnerRoutes(
  app: FastifyInstance,
  db: Db,
  s: RunnerSettings,
  sources: SourceSettings,
  evidenceDir: string,
  artifactDir: string,
  notes: Notifications,
) {
  const opts = { bodyLimit: RUNNER_FRAME_LIMIT };
  app.post<{ Body: RegisterRunnerRequest }>(
    RUNNER_PATHS.registerRunner,
    { ...opts, schema: { body: RegisterRunnerRequest, response: { 200: RegisterRunnerResponse } } },
    (req) => registerRunner(db, s, req.body),
  );
  // screenshots are bigger than a control frame: one file per call, base64 in JSON
  app.post<{ Body: UploadEvidenceRequest }>(
    RUNNER_PATHS.uploadEvidence,
    {
      bodyLimit: Math.ceil((EVIDENCE_LIMIT * 4) / 3) + RUNNER_FRAME_LIMIT,
      schema: { body: UploadEvidenceRequest },
    },
    (req) => uploadEvidence(db, evidenceDir, runnerAuth(req), req.body),
  );
  // delivery steps (06 §7.1): craft build output in, artifact files out
  app.post<{ Body: UploadArtifactRequest }>(
    RUNNER_PATHS.uploadArtifact,
    {
      bodyLimit: Math.ceil((ARTIFACT_LIMIT * 4) / 3) + RUNNER_FRAME_LIMIT,
      schema: { body: UploadArtifactRequest },
    },
    (req) => uploadArtifact(db, sources, artifactDir, runnerAuth(req), req.body),
  );
  app.post<{ Body: FetchArtifactRequest }>(
    RUNNER_PATHS.fetchArtifact,
    { ...opts, schema: { body: FetchArtifactRequest } },
    (req) => fetchArtifact(db, artifactDir, runnerAuth(req), req.body),
  );
  // a connector service fetches the files it publishes by the short-lived link it was handed
  app.get<{ Params: LinkParts }>(`${ARTIFACT_LINK_PATH}/:ws/:sha/:exp/:mac`, async (req, reply) => {
    const file = artifactOfLink(sources.masterKey, artifactDir, req.params);
    if (!file) return reply.code(404).send({ code: 'artifact.not_found', message: 'not found' });
    return reply.type('application/octet-stream').send(fs.createReadStream(file));
  });

  const rpc = <B extends TSchema>(
    body: B,
    run: (auth: RunnerAuth, b: Static<B>) => Promise<unknown>,
    reply?: TSchema,
  ): TunnelRpc => ({ body, run: run as TunnelRpc['run'], ...(reply ? { reply } : {}) });
  const rpcs: Record<RunnerRpc, TunnelRpc> = {
    heartbeatAndPoll: rpc(
      HeartbeatRequest,
      (a, b) => heartbeatAndPoll(db, s, a, b, sources.masterKey),
      HeartbeatResponse,
    ),
    completeRoundStep: rpc(
      CompleteStepRequest,
      async (a, b) => {
        const next = await completeRoundStep(db, s, a, b);
        return { accepted: true, ...(next ? { next } : {}) };
      },
      CompleteStepResponse,
    ),
    fetchCredential: rpc(
      FetchCredentialRequest,
      (a, b) => fetchCredential(db, sources, a, b),
      CredentialEnvelope,
    ),
    // delivery steps (06 §7.1): the release step's accounts, ancestry and merges on the platform
    fetchStepSecrets: rpc(
      HeldLease,
      (a, b) => fetchStepSecrets(db, sources, a, b),
      CredentialEnvelope,
    ),
    checkAncestry: rpc(CheckAncestryRequest, (a, b) => checkAncestry(db, sources, a, b)),
    mergeOnServer: rpc(HeldLease, (a, b) => mergeOnServer(db, sources, a, b), MergeOnServerResult),
    providerCall: rpc(
      ProviderCallRequest,
      (a, b) => providerCall(db, sources, a, b),
      ProviderCallResult,
    ),
    rotateKeys: rpc(RotateKeysRequest, (a, b) => rotateKeys(db, a, b), RotateKeysResponse),
  };
  runnerTunnel(app, db, notes, rpcs);
}
