// Bot executor (docs/06 §5). E0-5: sandbox container runner and two-phase dependencies.
// S1: long-running runs driven over stdio, per-round network + relay. M3i: the sandbox interface,
// Docker or host processes.
// E1: RunnerTransport client, enrollment, the heartbeat / step loop and the trial build step.
// E2: engine driver and registry, workspaces, the AI node and the host replay verdict.
export {
  DEFAULT_LIMITS,
  OUT,
  WORK,
  agentSandbox,
  sh,
  type IsolationTier,
  type Mount,
  type RoundNetwork,
  type RunOptions,
  type RunResult,
  type Sandbox,
  type SandboxImage,
  type SandboxLimits,
  type StartedContainer,
} from './sandbox/sandbox.ts';
export { dockerSandbox, type DockerSandbox } from './sandbox/docker.ts';
export { processSandbox, type ProcessSandboxOptions } from './sandbox/process.ts';
export { openSandbox, type IsolationConfig } from './sandbox/open.ts';
export { cachesDir, workspaceCaches } from './sandbox/caches.ts';
export {
  cloneDepsForRound,
  depsKey,
  installRoundDeps,
  offlineInstallScript,
  prepareDeps,
  type PreparedDeps,
  type RoundDepsStep,
} from './sandbox/deps.ts';
export {
  RunnerApiError,
  runnerTransport,
  type RunnerCredentials,
  type RunnerTransport,
} from './runner/transport.ts';
export { loadOrEnroll, rotateIdentity } from './runner/identity.ts';
export {
  SLOT_KINDS,
  SlotPool,
  defaultSlots,
  type SlotKind,
  type SlotLimits,
} from './runner/slots.ts';
export {
  startRunnerLoop,
  type RunnerLoop,
  type StepHandler,
  type StepResult,
} from './runner/loop.ts';
export { trialBuild, type TrialBuildOptions } from './steps/trial-build.ts';
export {
  DEFAULT_DRIVE_LIMITS,
  FOLLOW_UP,
  driveAgent,
  type DriveLimits,
  type DriveResult,
} from './agent/driver.ts';
export { loadRuntime } from './agent/registry.ts';
export { branchFor } from './steps/workspace.ts';
