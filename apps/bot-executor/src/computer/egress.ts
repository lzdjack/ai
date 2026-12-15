// The way out of the sandbox on a member's own computer (docs/06 §16.8, AC5-4c). A sandboxed run may connect
// to one port only: this outlet on loopback. Each connection it takes is dialled up to the gateway's egress
// channel with a fresh proof, and the gateway hands it to the egress proxy as this computer, so what the run
// reaches follows the AI network rules for personal computers, and each request shows in the egress records,
// as on a server computer. The gateway's welcome brings the proxy's CA (runs trust only it) and the secret
// placeholders; with no welcome yet, or no egress proxy on the server, every connection is refused.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  COMPUTER_EGRESS_READY,
  COMPUTER_PATHS,
  type ComputerEgressHello,
  type ComputerWelcome,
  egressRunEnv,
} from '@cloudcraft/core-protocol/computer';
import type { ComputerIdentity } from './identity.ts';

/** this many bytes waiting for the gateway and the run is read no more until they are sent */
const HIGH_WATER = 1 << 20;

export interface ComputerEgress {
  /** the loopback port the sandbox may connect to */
  port: number;
  /** what every sandboxed run gets on top: the proxy, its CA, the secret placeholders */
  runEnv(): Record<string, string>;
  /** the gateway's word on egress, from each welcome */
  welcome(e: ComputerWelcome['egress']): void;
  close(): void;
}

export async function openComputerEgress(o: { id: ComputerIdentity }): Promise<ComputerEgress> {
  const url = new URL(COMPUTER_PATHS.egress, o.id.server);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  // not in this computer's own folder: sandboxed runs never read that (its key is there); a CA is no secret
  const caFile = path.join(os.tmpdir(), `cc-egress-ca-${o.id.envId}.pem`);
  let placeholders: Record<string, string> = {};

  const server = net.createServer((run) => {
    run.pause();
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    let ready = false;
    const end = () => {
      run.destroy();
      if (ws.readyState <= WebSocket.OPEN) ws.close();
    };
    const drained = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount < HIGH_WATER) run.resume();
      else setTimeout(drained, 20);
    };
    ws.addEventListener('open', () => {
      const hello: ComputerEgressHello = {
        type: 'egress',
        env_id: o.id.envId,
        public_key: o.id.publicKey,
        proof: o.id.prove(),
      };
      ws.send(JSON.stringify(hello));
    });
    ws.addEventListener('message', (ev) => {
      if (!ready) {
        if (ev.data !== COMPUTER_EGRESS_READY) return end();
        ready = true;
        run.resume();
        return;
      }
      if (typeof ev.data === 'string') return end();
      run.write(Buffer.from(ev.data as ArrayBuffer));
    });
    ws.addEventListener('close', end);
    ws.addEventListener('error', end);
    run.on('data', (chunk) => {
      ws.send(chunk);
      if (ws.bufferedAmount >= HIGH_WATER) {
        run.pause();
        setTimeout(drained, 20);
      }
    });
    run.on('error', end);
    run.on('close', end);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;

  return {
    port,
    runEnv: () => ({
      ...placeholders,
      ...egressRunEnv(`http://127.0.0.1:${port}`, caFile),
      // Node's own fetch goes by the proxy variables only when asked
      NODE_USE_ENV_PROXY: '1',
    }),
    welcome(e) {
      placeholders = e?.env ?? {};
      if (e) fs.writeFileSync(caFile, e.ca_pem, { mode: 0o644 });
      else fs.rmSync(caFile, { force: true });
    },
    close: () => server.close(),
  };
}
