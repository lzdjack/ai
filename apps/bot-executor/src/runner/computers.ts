// 团队执行器上托管 AI 同事的电脑（docs/06 §16.8「设计（AC8c）」）：执行器在自己机器的 Docker 里起、休眠、
// 回收个人电脑和任务工作区，和服务端 `docker` 提供方共用同一份 `@cloudcraft/docker-sandbox`。
//
// 接线：
// - 控制面：服务端经执行器现有的出站隧道发 env.ensure / suspend / destroy / status，执行器做完回结果。
// - 电脑连网关（8080）：本机开一个只听 127.0.0.1 的 HTTP/WS 转发（网关桥），把电脑容器发来的登记、连接和 Git
//   代理请求转到 CC_RUNNER_SERVER（复用执行器已配好的 TLS、自签证书和企业代理）。
// - 电脑出网（3128）：本机开一个只听 127.0.0.1 的 TCP 转发（出网桥），从 cc-relay 读出第一行 `CC-EGRESS <令牌>`，
//   经网关的 `/v1/computers/egress` WebSocket 通道转给服务端的出口代理。规则、密钥替换、出网记录全在服务端，
//   真密钥不落到执行器机器上。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  COMPUTER_EGRESS_READY,
  COMPUTER_PATHS,
  type IsolationTier,
  type RunnerComputerSlots,
  type RunnerEgressHello,
  type RunnerHostComputers,
} from '@cloudcraft/core-protocol';
import {
  dockerIsolation,
  dockerProvider,
  dockerRuntime,
  stopLabeledComputers,
  type DockerRuntime,
  type EnvConnect,
  type EnvSpec,
} from '@cloudcraft/docker-sandbox';
import type { RunnerCredentials } from './transport.ts';
import type { EnvCall } from './tunnel.ts';

/** 标在这台执行器起的电脑容器、中继和内部网络上（不标卷），启动和退出时按它清理 */
export const RUNNER_COMPUTER_LABEL = 'cloudcraft.computer.runner';

/** 出网桥每帧最多发这么多字节（远小于网关 64KB 帧上限，避免 1009） */
const EGRESS_CHUNK = 32 * 1024;
/** 出网桥积压到这么多字节就暂停读中继 */
const HIGH_WATER = 1 << 20;
/** 运行时探测失败后隔多久再试一次（心跳不每次刷 docker info） */
const PROBE_RETRY_MS = 30_000;
/** 第一行 CC-EGRESS <令牌> 的上限 */
const HEADER_LIMIT = 4096;

interface Bridge {
  port: number;
  close(): Promise<void>;
}

/** 网关桥只放电脑执行器用的路径：登记、WS 连接、Git 代理 */
const gatewayPathAllowed = (url: string) =>
  url.startsWith('/v1/computers/') || url.startsWith('/v1/runner/git/');

/**
 * 本机网关桥（127.0.0.1）：把电脑中继转来的 HTTP（登记、Git 代理）和 WebSocket（/v1/computers/connect）
 * 发往 CC_RUNNER_SERVER。复用执行器在 useServerNetwork 里设好的证书和代理，不把电脑暴露给宿主机别的端口。
 */
async function openGatewayBridge(serverUrl: string): Promise<Bridge> {
  const base = new URL(serverUrl);
  const mod = base.protocol === 'https:' ? https : http;
  const openSockets = new Set<Duplex>();

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    if (!gatewayPathAllowed(rawUrl)) {
      req.resume();
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('forbidden');
      return;
    }
    const target = new URL(rawUrl, base);
    const up = mod.request(
      target,
      {
        method: req.method,
        headers: { ...req.headers, host: target.host },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end();
    });
    req.on('error', () => up.destroy());
    req.pipe(up);
  });

  server.on('upgrade', (req, client, head) => {
    const rawUrl = req.url ?? '/';
    if (!rawUrl.startsWith(COMPUTER_PATHS.connect)) {
      client.destroy();
      return;
    }
    const target = new URL(rawUrl, base);
    openSockets.add(client);
    const up = mod.request(target, {
      method: 'GET',
      headers: { ...req.headers, host: target.host },
    });
    const drop = () => {
      openSockets.delete(client);
      client.destroy();
      up.destroy();
    };
    up.on('upgrade', (upRes, upSock, upHead) => {
      openSockets.add(upSock);
      const lines = [
        `HTTP/1.1 ${upRes.statusCode ?? 101} ${upRes.statusMessage ?? 'Switching Protocols'}`,
      ];
      for (let i = 0; i < upRes.rawHeaders.length; i += 2)
        lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`);
      client.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upHead.length) client.write(upHead);
      if (head.length) upSock.write(head);
      const end = () => {
        openSockets.delete(client);
        openSockets.delete(upSock);
        client.destroy();
        upSock.destroy();
      };
      client.on('error', end);
      client.on('close', end);
      upSock.on('error', end);
      upSock.on('close', end);
      client.pipe(upSock);
      upSock.pipe(client);
    });
    up.on('response', (upRes) => {
      client.end(
        `HTTP/1.1 ${upRes.statusCode ?? 502} ${upRes.statusMessage ?? 'Bad Gateway'}\r\nconnection: close\r\n\r\n`,
      );
      upRes.resume();
      openSockets.delete(client);
    });
    up.on('error', drop);
    client.on('error', drop);
    up.end();
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of openSockets) s.destroy();
        openSockets.clear();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * 本机出网桥（127.0.0.1）：接电脑中继发来的每条连接，读出第一行 `CC-EGRESS <令牌>`，拿着执行器凭据和令牌
 * 拨上服务端网关的 `/v1/computers/egress` WebSocket 通道，再双向搬字节。
 */
async function openEgressBridge(serverUrl: string, creds: RunnerCredentials): Promise<Bridge> {
  const wsUrl = new URL(COMPUTER_PATHS.egress, serverUrl);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const active = new Set<() => void>();

  const server = net.createServer((sock) => {
    let headerBuf = Buffer.alloc(0);
    let pending: Buffer[] = [];
    let ws: WebSocket | null = null;
    let ready = false;
    let closed = false;

    const end = () => {
      if (closed) return;
      closed = true;
      pending = [];
      active.delete(end);
      sock.destroy();
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
    };
    active.add(end);

    const sendBinary = (buf: Buffer) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (let i = 0; i < buf.length; i += EGRESS_CHUNK)
        ws.send(new Uint8Array(buf.subarray(i, Math.min(i + EGRESS_CHUNK, buf.length))));
    };
    const drained = () => {
      if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount < HIGH_WATER) sock.resume();
      else setTimeout(drained, 20);
    };

    const startTunnel = (token: string, rest: Buffer) => {
      sock.pause();
      if (rest.length) pending.push(rest);
      const socket = new WebSocket(wsUrl);
      socket.binaryType = 'arraybuffer';
      ws = socket;
      socket.addEventListener('open', () => {
        const hello: RunnerEgressHello = {
          type: 'runner_egress',
          runner_id: creds.runnerId,
          secret: creds.secret,
          token,
        };
        socket.send(JSON.stringify(hello));
      });
      socket.addEventListener('message', (ev) => {
        if (!ready) {
          if (ev.data !== COMPUTER_EGRESS_READY) return end();
          ready = true;
          for (const buf of pending) sendBinary(buf);
          pending = [];
          sock.resume();
          return;
        }
        if (typeof ev.data === 'string') return end();
        sock.write(Buffer.from(ev.data as ArrayBuffer));
      });
      socket.addEventListener('close', end);
      socket.addEventListener('error', end);
    };

    sock.on('data', (chunk) => {
      if (!ws) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const nl = headerBuf.indexOf(0x0a);
        if (nl < 0) {
          if (headerBuf.length > HEADER_LIMIT) end();
          return;
        }
        const firstLine = headerBuf.subarray(0, nl).toString('utf8');
        const m = /^CC-EGRESS (\S+)\r?$/.exec(firstLine);
        if (!m) return end();
        const rest = headerBuf.subarray(nl + 1);
        headerBuf = Buffer.alloc(0);
        startTunnel(m[1]!, rest);
        return;
      }
      if (!ready) {
        pending.push(chunk);
        return;
      }
      sendBinary(chunk);
      if (ws.bufferedAmount >= HIGH_WATER) {
        sock.pause();
        setTimeout(drained, 20);
      }
    });
    sock.on('error', end);
    sock.on('close', end);
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const end of [...active]) end();
        server.close(() => resolve());
      }),
  };
}

export interface RunnerComputersOptions {
  server: string;
  creds: RunnerCredentials;
  /** 仓库根或安装包里的 executor/ 目录（含 apps/bot-executor 和 infra/sandbox） */
  executorDir: string;
  /** 这台执行器跑步骤时的隔离方式；不是 container（Docker）时不能开电脑 */
  stepIsolation: IsolationTier;
  /** 电脑用的 Docker 运行时：默认 auto（有 KVM+kata 用 microVM，否则 gVisor），runc 要显式设 */
  runtime: DockerRuntime | 'auto';
  /** 执行器按机器内存算出的默认电脑容量（个人电脑、任务工作区各几台） */
  slots: RunnerComputerSlots;
  log: (m: string) => void;
}

export interface RunnerComputers {
  /** 启动时探测一次，让第一次心跳就带上准确的能力和原因 */
  ready(): Promise<RunnerHostComputers>;
  /** 清理这台执行器上次运行留下的电脑容器、中继和网络（卷不动） */
  cleanupLeftovers(): Promise<number>;
  /** 随每次心跳报给服务端 */
  report(): RunnerHostComputers;
  /** 处理服务端经隧道下发的 env.ensure / suspend / destroy / status */
  handle(call: EnvCall): Promise<unknown>;
  /** 退出或被解绑时关桥接并停掉在跑的电脑容器（卷不动） */
  stop(): Promise<void>;
}

interface EnvEnsureParams {
  env_id: string;
  spec: EnvSpec;
  connect: Omit<EnvConnect, 'gatewayUrl' | 'egress'> & {
    gatewayUrl?: string;
    egress: Omit<EnvConnect['egress'], 'address'> & { address?: string };
  };
}

export function runnerComputers(o: RunnerComputersOptions): RunnerComputers {
  const probeRuntime = dockerRuntime(o.runtime);
  const provider = dockerProvider({
    runtime: o.runtime,
    executorDir: o.executorDir,
    labels: { [RUNNER_COMPUTER_LABEL]: o.creds.runnerId },
    requireOwnRelay: true,
  });

  let state: RunnerHostComputers =
    o.stepIsolation !== 'container'
      ? { isolation: null, unavailable: 'process_mode', slots: { personal: 0, task: 0 } }
      : { isolation: null, unavailable: 'no_runtime', slots: { personal: 0, task: 0 } };
  let probedAt = 0;
  let probing: Promise<RunnerHostComputers> | null = null;

  async function probe(): Promise<RunnerHostComputers> {
    if (o.stepIsolation !== 'container') return state;
    if (state.isolation) return state;
    if (probing) return probing;
    probing = probeRuntime()
      .then((rt) => {
        state = { isolation: dockerIsolation(rt), slots: o.slots };
        return state;
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        const unavailable = /no docker command|Cannot connect to the Docker daemon/i.test(msg)
          ? 'no_docker'
          : 'no_runtime';
        state = {
          isolation: null,
          unavailable,
          unavailable_detail: msg.slice(0, 300),
          slots: { personal: 0, task: 0 },
        };
        return state;
      })
      .finally(() => {
        probedAt = Date.now();
        probing = null;
      });
    return probing;
  }

  let bridges: Promise<{ gateway: Bridge; egress: Bridge }> | null = null;
  const activeRefs = new Set<string>();
  const openBridges = () =>
    (bridges ??= Promise.all([
      openGatewayBridge(o.server),
      openEgressBridge(o.server, o.creds),
    ]).then(
      ([gateway, egress]) => ({ gateway, egress }),
      (e: unknown) => {
        bridges = null;
        throw e;
      },
    ));

  return {
    ready: () => probe(),
    async cleanupLeftovers() {
      if (o.stepIsolation !== 'container') return 0;
      return stopLabeledComputers(RUNNER_COMPUTER_LABEL, o.creds.runnerId);
    },
    report() {
      if (
        o.stepIsolation === 'container' &&
        !state.isolation &&
        !probing &&
        Date.now() - probedAt >= PROBE_RETRY_MS
      )
        void probe();
      return state;
    },
    async handle(call) {
      if (o.stepIsolation !== 'container')
        throw new Error('this executor runs in process mode and cannot host computers');
      if (call.method === 'env.ensure') {
        const p = call.params as unknown as EnvEnsureParams;
        const b = await openBridges();
        const ref = await provider.ensure(p.env_id, p.spec, {
          gatewayUrl: `http://host.docker.internal:${b.gateway.port}`,
          code: p.connect.code,
          life: p.connect.life,
          egress: {
            address: `host.docker.internal:${b.egress.port}`,
            token: p.connect.egress.token,
            caPem: p.connect.egress.caPem,
            env: p.connect.egress.env,
          },
        });
        activeRefs.add(ref);
        const isolation = provider.capabilities().isolation;
        state = { isolation, slots: o.slots };
        return { ref, isolation };
      }
      if (call.method === 'env.suspend') {
        const ref = String(call.params.ref);
        await provider.suspend(ref);
        activeRefs.delete(ref);
        return { ok: true };
      }
      if (call.method === 'env.destroy') {
        const ref = String(call.params.ref);
        await provider.destroy(ref);
        activeRefs.delete(ref);
        return { ok: true };
      }
      if (call.method === 'env.status') {
        return { status: await provider.status(String(call.params.ref)) };
      }
      throw new Error(`unknown env method: ${String(call.method)}`);
    },
    async stop() {
      const opened = bridges;
      bridges = null;
      if (opened) {
        const b = await opened.catch(() => null);
        await b?.gateway.close();
        await b?.egress.close();
      }
      if (o.stepIsolation === 'container') {
        await Promise.all(
          [...activeRefs].map((ref) => provider.suspend(ref).catch(() => undefined)),
        );
        activeRefs.clear();
        await stopLabeledComputers(RUNNER_COMPUTER_LABEL, o.creds.runnerId);
      }
    },
  };
}
