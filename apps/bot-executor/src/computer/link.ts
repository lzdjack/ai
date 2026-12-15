// The computer's connection to the executor gateway (docs/06 §16.8, AC5-1): dialled out, so a computer
// behind a firewall or on a laptop needs no open port. It says hello with a fresh proof, signs another
// before refresh_before, answers each call by its id, and dials again with a growing pause when the
// connection drops. A computer the server no longer knows (removed, or enrolled again elsewhere) stops.
import {
  COMPUTER_CLOSE,
  COMPUTER_PART_CHARS,
  COMPUTER_PATHS,
  COMPUTER_PROTOCOL,
  type ComputerCommand,
  type ComputerHello,
  type ComputerReply,
  type ComputerReplyPart,
  type ComputerWelcome,
} from '@cloudcraft/core-protocol/computer';
import type { ComputerIdentity } from './identity.ts';
import { ComputerError, type Workspace } from './workspace.ts';

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

export interface ComputerLink {
  /** closes the connection and dials no more */
  stop(): void;
  /** resolves when the gateway refuses this computer for good */
  refused: Promise<string>;
}

export function connectComputer(o: {
  id: ComputerIdentity;
  workspace: Workspace;
  version: string;
  isolation: ComputerHello['isolation'];
  onState?: (s: 'online' | 'offline') => void;
  /** each welcome: what the gateway says about the sandbox's egress (AC5-4c) */
  onWelcome?: (w: ComputerWelcome) => void;
}): ComputerLink {
  let stopped = false;
  let socket: WebSocket | null = null;
  let attempt = 0;
  let refreshTimer: NodeJS.Timeout | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let refuse!: (why: string) => void;
  const refused = new Promise<string>((r) => (refuse = r));
  const url = new URL(COMPUTER_PATHS.connect, o.id.server);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

  const send = (ws: WebSocket, frame: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };

  async function answer(ws: WebSocket, c: ComputerCommand) {
    let reply: ComputerReply;
    try {
      reply = { id: c.id, result: await o.workspace.handle(c.method, c.params) };
    } catch (e) {
      reply = {
        id: c.id,
        error:
          e instanceof ComputerError
            ? { code: e.code, message: e.message }
            : { code: 'failed', message: e instanceof Error ? e.message : String(e) },
      };
    }
    const text = JSON.stringify({ result: reply.result, error: reply.error });
    const parts = Math.max(1, Math.ceil(text.length / COMPUTER_PART_CHARS));
    for (let part = 0; part < parts; part++) {
      const frame: ComputerReplyPart = {
        type: 'reply',
        id: c.id,
        part,
        parts,
        data: text.slice(part * COMPUTER_PART_CHARS, (part + 1) * COMPUTER_PART_CHARS),
      };
      send(ws, frame);
    }
  }

  function dial() {
    if (stopped) return;
    const ws = new WebSocket(url);
    socket = ws;
    ws.addEventListener('open', () => {
      const hello: ComputerHello = {
        type: 'hello',
        env_id: o.id.envId,
        public_key: o.id.publicKey,
        proof: o.id.prove(),
        executor_version: o.version,
        protocol: [COMPUTER_PROTOCOL.min, COMPUTER_PROTOCOL.max],
        isolation: o.isolation,
        platform: process.platform,
      };
      send(ws, hello);
    });
    ws.addEventListener('message', (ev) => {
      let frame: ComputerWelcome | ComputerCommand;
      try {
        frame = JSON.parse(String(ev.data)) as ComputerWelcome | ComputerCommand;
      } catch {
        return;
      }
      if (frame.type === 'welcome') {
        attempt = 0;
        o.onWelcome?.(frame);
        o.onState?.('online');
        // sign again halfway to the deadline, so a slow moment does not cost the connection
        const every = Math.max(1_000, (frame.refresh_before - Date.now()) / 2);
        if (refreshTimer) clearInterval(refreshTimer);
        refreshTimer = setInterval(() => send(ws, { type: 'refresh', proof: o.id.prove() }), every);
      } else if (frame.type === 'call') void answer(ws, frame);
    });
    ws.addEventListener('close', (ev) => {
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = null;
      if (socket === ws) socket = null;
      o.onState?.('offline');
      if (
        ev.code === COMPUTER_CLOSE.unauthorized ||
        ev.code === COMPUTER_CLOSE.removed ||
        ev.code === COMPUTER_CLOSE.protocol
      ) {
        stopped = true;
        refuse(ev.reason || String(ev.code));
        return;
      }
      if (stopped) return;
      retryTimer = setTimeout(dial, BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)]);
    });
    // a failed dial is followed by close, which dials again
    ws.addEventListener('error', () => {});
  }

  dial();
  return {
    refused,
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (refreshTimer) clearInterval(refreshTimer);
      socket?.close(1000, 'stopping');
    },
  };
}
