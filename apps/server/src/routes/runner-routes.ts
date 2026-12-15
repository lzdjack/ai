// RunnerTransport (docs/06 §5.3a). Control calls go through the tunnel (runner-tunnel.ts); what is
// not a control frame stays HTTPS: enrollment, which carries its one-time token, and files, with
// `Authorization: Runner <runner_id>:<secret>`.
import fs from 'node:fs';
import http from 'node:http';
import {
  GitAccessRequest,
  ReportPushRequest,
  RunnerGitAccess,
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
  CloseModelRoundRequest,
  ModelRoundUsage,
  OpenModelRoundRequest,
  OpenModelRoundResponse,
  RUNNER_MODEL_AUTH,
  UploadEvidenceRequest,
  type RunnerRpc,
  RunnerSealedKeys,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static, type TSchema } from 'typebox';
import { RunnerAuthError, withRunnerTx, type Db } from '../db/client.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import { runnerSealedKeys } from '../service/encryption-service.ts';
import { closeModelRound, openModelRound } from '../service/runner-model-service.ts';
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
import { ApiFailure } from '../service/errors.ts';
import { fetchGitAccess, reportPush } from '../service/git-proxy.ts';

const AUTH = /^Runner ([0-9a-f-]{36}):(\S+)$/;
const MODEL_AUTH = /^([0-9a-f-]{36}):(\S+)$/;
/** a model request carries the whole conversation so far */
const MODEL_BODY_LIMIT = 32 * 1024 * 1024;
/** request headers that belong to this hop, not the next */
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', RUNNER_MODEL_AUTH]);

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
  proxy?: ModelProxy,
) {
  const opts = { bodyLimit: RUNNER_FRAME_LIMIT };
  // 一行命令接入 (01 §14.5): the install scripts the enrollment command fetches; no sign-in, nothing secret
  for (const [file, type] of [
    ['install.sh', 'text/x-shellscript; charset=utf-8'],
    ['install.ps1', 'text/plain; charset=utf-8'],
  ] as const) {
    const body = fs.readFileSync(new URL(`../runner-install/${file}`, import.meta.url));
    app.get(`/runner/${file}`, (_req, reply) =>
      reply.header('content-type', type).header('cache-control', 'no-store').send(body),
    );
  }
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

  // model traffic of an executor on another machine (M3j), streamed to the model proxy as it comes:
  // signed in as the runner, the round token stays in the request for the proxy to check
  app.register(async (f) => {
    f.removeAllContentTypeParsers();
    f.addContentTypeParser('*', { bodyLimit: MODEL_BODY_LIMIT }, (_req, _payload, done) =>
      done(null),
    );
    f.all(`${RUNNER_PATHS.model}/*`, async (req, reply) => {
      const m = MODEL_AUTH.exec(String(req.headers[RUNNER_MODEL_AUTH] ?? ''));
      if (!m) throw new RunnerAuthError();
      await withRunnerTx(db, { runnerId: m[1]!, secret: m[2]! }, async () => {});
      if (!proxy) throw new ApiFailure(503, 'model.proxy_unreachable');
      const port = (await proxy.info().catch(() => null))?.port;
      if (!port) throw new ApiFailure(503, 'model.proxy_unreachable');
      const headers = Object.fromEntries(
        Object.entries(req.headers).filter(([k]) => !HOP.has(k.toLowerCase())),
      );
      reply.hijack();
      const up = http.request(
        {
          host: '127.0.0.1',
          port,
          method: req.method,
          path: `/llm${req.url.slice(RUNNER_PATHS.model.length)}`,
          headers,
        },
        (res) => {
          reply.raw.writeHead(res.statusCode ?? 502, res.headers);
          res.pipe(reply.raw);
        },
      );
      up.on('error', () => {
        if (!reply.raw.headersSent) reply.raw.writeHead(502);
        reply.raw.end();
      });
      req.raw.on('aborted', () => up.destroy());
      reply.raw.on('close', () => up.destroy());
      req.raw.pipe(up);
    });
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
    // git goes through the Git proxy (06 §16.13): the way to each repo of the step, pushes made directly
    fetchGitAccess: rpc(
      GitAccessRequest,
      (a, b) => fetchGitAccess(db, sources, a, b),
      RunnerGitAccess,
    ),
    reportPush: rpc(ReportPushRequest, (a, b) => reportPush(db, sources, a, b)),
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
    // 数据加密 (M3r): its copy of the workspace key and the personal accounts sealed to it
    sealedKeys: rpc(Type.Object({}), (a) => runnerSealedKeys(db, a), RunnerSealedKeys),
    // model rounds of an executor on another machine (M3j)
    openModelRound: rpc(
      OpenModelRoundRequest,
      (a, b) => openModelRound(db, proxy, a, b),
      OpenModelRoundResponse,
    ),
    closeModelRound: rpc(
      CloseModelRoundRequest,
      (a, b) => closeModelRound(db, proxy, a, b),
      ModelRoundUsage,
    ),
  };
  runnerTunnel(app, db, notes, rpcs);
}
