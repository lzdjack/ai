// Launching Pi in the executor's sandbox (docs/06 §5.4, §11.1): a container, or a process on the
// executor's machine. Pi runs as `pi --mode rpc` with a provider that points at the relay; the round
// token stands in for the API key, and the model proxy on the host swaps in the real key.
// What it is given is mounted; the command finds each mount through its variable, wherever the
// sandbox puts it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HostToolDecl, ModelApi } from '@cloudcraft/core-protocol';

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

/** The plugin's state dir of the round (agent/, session/, system.md) and its extension, read-only. */
export const PI_MOUNTS = {
  round: { container: '/round', env: 'CC_PI_ROUND' },
  extension: { container: '/opt/cc-pi', env: 'CC_PI_EXT' },
} as const;

/** Host directory mounted at PI_MOUNTS.extension. */
export const EXTENSION_SRC = import.meta.dirname;

/**
 * The plugin's own Pi, the version it was built against. A process on the executor's machine reaches
 * it; a container does not, and runs the Pi of its image (infra/sandbox/Dockerfile, same version).
 */
export const PI_CLI = (() => {
  // the package exports its library (dist/index.js) only; the CLI is next to it
  const entry = fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'));
  const pkg = path.resolve(path.dirname(entry), '..');
  const bin = (
    JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')) as {
      bin: { pi: string };
    }
  ).bin.pi;
  return path.join(pkg, bin);
})();

const PROVIDER = 'cc';
/** Pi's own tools; a step that may not change files goes without the last two */
const READ_TOOLS = ['read', 'bash'];
const EDIT_TOOLS = ['edit', 'write'];

/** Writes the round's Pi config into `stateDir`. */
export function writePiRoundFiles(o: {
  stateDir: string;
  model: { api: ModelApi; id: string };
  thinking: ThinkingLevel;
  relay: { url: string; token: string };
  tools: HostToolDecl[];
  systemPrompt: string;
}): void {
  const agentDir = path.join(o.stateDir, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(o.stateDir, 'session'), { recursive: true });
  const models = {
    providers: {
      [PROVIDER]: {
        name: 'CloudCraft model proxy',
        baseUrl: `${o.relay.url}/llm`,
        api: o.model.api,
        apiKey: o.relay.token,
        models: [{ id: o.model.id, reasoning: o.thinking !== 'off' }],
      },
    },
  };
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify(models, null, 2));
  fs.writeFileSync(path.join(agentDir, 'bridge.json'), JSON.stringify(o.relay));
  fs.writeFileSync(path.join(agentDir, 'tools.json'), JSON.stringify(o.tools));
  fs.writeFileSync(path.join(o.stateDir, 'system.md'), o.systemPrompt);
}

/**
 * Shell command for the sandbox. Everything Pi would discover on its own (context files,
 * project extensions, skills, prompt templates, MCP) is off: repo content is untrusted material.
 */
export function piCommand(o: {
  model: string;
  thinking: ThinkingLevel;
  tools: string[];
  readOnly?: boolean;
  continueSession: boolean;
}): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    // the plugin's own Pi when the sandbox reaches it, the image's otherwise
    'if [ -f "$CC_PI_CLI" ]; then set -- node "$CC_PI_CLI"; else set -- pi; fi;',
    `export PI_CODING_AGENT_DIR="$${PI_MOUNTS.round.env}/agent";`,
    'exec "$@"',
    '--mode rpc',
    `--provider ${PROVIDER}`,
    `--model ${q(o.model)}`,
    `--thinking ${o.thinking}`,
    `--session-dir "$${PI_MOUNTS.round.env}/session"`,
    ...(o.continueSession ? ['--continue'] : []),
    `-e "$${PI_MOUNTS.extension.env}/extension.ts"`,
    `--tools ${[...READ_TOOLS, ...(o.readOnly ? [] : EDIT_TOOLS), ...o.tools].join(',')}`,
    '--no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp',
    '--no-context-files --no-approve --offline',
    `--append-system-prompt "$${PI_MOUNTS.round.env}/system.md"`,
  ].join(' ');
}

/** Pi offline, no update check, no telemetry (the image sets these too) */
export const PI_ENV = {
  CC_PI_CLI: PI_CLI,
  PI_OFFLINE: '1',
  PI_SKIP_VERSION_CHECK: '1',
  PI_TELEMETRY: '0',
};
