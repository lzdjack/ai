// An engine plugin for drills that must not call a model (pnpm runner:browser): in the real round
// sandbox (round network, relay, the workspace mounted) it applies the patches it is configured with and
// calls submit_delivery through the relay, the way an agent would. Loaded by the executor through
// CC_AGENT_RUNTIME like any engine (docs/06 §11.4); it only proves the host side, not an agent.
// With `ask` it first asks people through ask_user (06 §5.6) and patches only once the task it is
// given carries an answer. With `supplement` it waits for a person's note first and answers it. With `diagnosis` it changes nothing but its `patches` (new test files) and
// calls submit_diagnosis (06 §5.7) instead of submit_delivery — until a reviewer sends the round back.
import fs from 'node:fs';
import type { AgentEvent, AgentRuntimePlugin } from '@cloudcraft/core-protocol';

interface PatchEngineConfig {
  /** repo → unified diff, applied with git apply in that repository of the workspace ($CC_WORK) */
  patches: Record<string, string>;
  /** submit_delivery parameters */
  delivery: unknown;
  /** submit_diagnosis parameters: in place of the delivery in the rounds before a review; its tests */
  diagnosis?: { patches?: Record<string, string>; submit: unknown };
  /** ask_user parameters: asked until the task brings an answer */
  ask?: unknown;
  /** waits for a person's note while it runs (06 §5.5) and answers it with this, then goes on */
  supplement?: { adopted: boolean; note: string };
}

const b64 = (v: unknown) =>
  Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64');

const ASK_SCRIPT = `exec 2>&1; node -e '
fetch(process.env.CC_RELAY + "/tools/ask_user", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer " + process.env.CC_TOKEN },
  body: Buffer.from(process.env.CC_ASK, "base64").toString(),
}).then(async (r) => { console.log("ASK " + r.status + " " + (await r.text()).slice(0, 300)); process.exit(r.ok ? 0 : 1); });
'`;

const ACK_SCRIPT = `exec 2>&1; node -e '
fetch(process.env.CC_RELAY + "/tools/ack_supplement", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer " + process.env.CC_TOKEN },
  body: Buffer.from(process.env.CC_ACK, "base64").toString(),
}).then(async (r) => { console.log("ACK " + r.status + " " + (await r.text()).slice(0, 300)); process.exit(r.ok ? 0 : 1); });
'`;

const SCRIPT = `exec 2>&1; node -e '
const fs = require("fs"), cp = require("child_process"), os = require("os"), path = require("path");
const patch = path.join(os.tmpdir(), "fix.patch");
const patches = JSON.parse(Buffer.from(process.env.CC_PATCHES, "base64").toString());
for (const [repo, p] of Object.entries(patches)) {
  fs.writeFileSync(patch, p);
  const git = (args, stdio) => cp.execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: path.join(process.env.CC_WORK, repo), stdio });
  // a later round starts from the pushed fix branch: a patch that is already in is skipped
  let applied = false;
  try { git(["apply", "--reverse", "--check", patch], "ignore"); applied = true; } catch {}
  if (applied) console.log("already applied: " + repo);
  else git(["apply", patch], "inherit");
}
fetch(process.env.CC_RELAY + "/tools/" + process.env.CC_SUBMIT, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer " + process.env.CC_TOKEN },
  body: Buffer.from(process.env.CC_DELIVERY, "base64").toString(),
}).then(async (r) => { console.log("SUBMIT " + r.status + " " + (await r.text()).slice(0, 300)); process.exit(r.ok ? 0 : 1); });
'`;

const plugin: AgentRuntimePlugin = {
  manifest: {
    id: 'runtime-patch',
    name: 'Patch (drill)',
    version: '0',
    configSchema: {} as never,
    capabilities: {
      supportsMidRunSteer: true,
      supportsThinkingStream: false,
      supportsExactTokenCost: false,
      supportsCrossNodeResume: false,
      supportsContextHook: false,
    },
  },
  async start(ctx) {
    // node config first; plans compiled by the server (tickets) carry no engine settings, so a drill
    // can hand them over in a file instead
    const fromFile = process.env.CC_PATCH_ENGINE_FILE
      ? (JSON.parse(fs.readFileSync(process.env.CC_PATCH_ENGINE_FILE, 'utf8')) as PatchEngineConfig)
      : null;
    const cfg = ((ctx.config as unknown as PatchEngineConfig).patches
      ? ctx.config
      : fromFile) as unknown as PatchEngineConfig;
    if (!cfg?.patches)
      throw new Error('patch engine: no patches (node config or CC_PATCH_ENGINE_FILE)');
    const listeners = new Set<(e: AgentEvent) => void>();
    const emit = (e: AgentEvent) => listeners.forEach((l) => l(e));
    let kill: (() => void) | null = null;
    let steered!: (id: string) => void;
    const note = new Promise<string>((ok) => (steered = ok));
    const supplementId = (text: string) => /<supplement id="([^"]+)">/.exec(text)?.[1];
    return {
      async steer(message) {
        const id = supplementId(message);
        if (id) steered(id);
      },
      async run(message) {
        if (cfg.supplement) {
          const id = supplementId(message) ?? (await note);
          const p = ctx.sandbox.start({
            command: ACK_SCRIPT,
            env: {
              CC_ACK: b64({ id, ...cfg.supplement }),
              CC_RELAY: ctx.relay.url,
              CC_TOKEN: ctx.relay.token,
            },
          });
          kill = p.kill;
          await p.exited;
        }
        const ask = !!cfg.ask && !message.includes('<material source="answer">');
        const diagnosis = message.includes('<material source="review">') ? null : cfg.diagnosis;
        const tool = ask ? 'ask_user' : diagnosis ? 'submit_diagnosis' : 'submit_delivery';
        emit({
          type: 'tool_start',
          tool,
          summary: ask ? 'ask people' : 'apply patches and submit',
        });
        const p = ctx.sandbox.start({
          command: ask ? ASK_SCRIPT : SCRIPT,
          env: {
            ...(ask
              ? { CC_ASK: b64(cfg.ask) }
              : {
                  CC_PATCHES: b64(diagnosis ? (diagnosis.patches ?? {}) : cfg.patches),
                  CC_DELIVERY: b64(diagnosis ? diagnosis.submit : cfg.delivery),
                  CC_SUBMIT: tool,
                }),
            CC_RELAY: ctx.relay.url,
            CC_TOKEN: ctx.relay.token,
          },
        });
        kill = p.kill;
        let out = '';
        p.stdout.on('data', (d) => (out += Buffer.from(d).toString()));
        const code = await p.exited;
        emit({ type: 'tool_end', tool, is_error: code !== 0 });
        if (out.trim()) emit({ type: 'text', text: out.trim().slice(0, 500) });
        emit({ type: 'turn_end' });
        return code === 0 ? { reason: 'settled' } : { reason: 'crashed', error: out.slice(-500) };
      },
      async abort() {
        kill?.();
      },
      on(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async close() {},
    };
  },
};

export default plugin;
