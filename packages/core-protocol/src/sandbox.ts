// The executor's sandbox as the steps that start processes in it see it (docs/06 §5.3): a container
// or a host process, on the round's isolated network, working in the workspace.

export interface SandboxMount {
  host: string;
  container: string;
  readonly?: boolean;
  /**
   * The variable the run gets holding where the mount is as the run sees it: `container` inside a
   * container, the host path when the executor runs steps as host processes (06 §5.3). Commands name
   * mounted paths only through it ("$CC_X/…"), never by `container`.
   */
  env?: string;
}

/** A running container or process whose stdio the step drives. */
export interface SandboxProcess {
  stdin: { write(chunk: string): unknown; end(): unknown };
  stdout: { on(event: 'data', fn: (chunk: Uint8Array) => void): unknown };
  /** resolves with the exit code once the container is gone */
  exited: Promise<number | null>;
  kill(): void;
}

/**
 * What a step that drives a long-running process (the browser) is handed: the run is already on the
 * round's isolated network, its working directory is the workspace (each repository a subdirectory,
 * also in $CC_WORK), resource limits and labels set. It adds its own mounts with `env` names and
 * refers to them in `command` only through those variables.
 */
export interface AgentSandbox {
  start(o: {
    /** sh -c */
    command: string;
    env?: Record<string, string>;
    mounts?: SandboxMount[];
  }): SandboxProcess;
}
