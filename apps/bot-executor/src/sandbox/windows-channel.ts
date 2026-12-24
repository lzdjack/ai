// The executor's end of what a run in an AppContainer is connected by (docs/06 §5.3): named pipes only
// that run may open, each leading to one port and nothing else. The other end is windows-relay.mjs.
import net from 'node:net';
import { capabilityNamed, type PipeEnd } from './windows.ts';
import { openPipeTo } from './windows-api.ts';

export interface Channel {
  end: PipeEnd;
  close(): void;
}

/** how long a call waits for the run to take it */
const TAKE_MS = 10_000;

async function listen(server: net.Server, name: string): Promise<PipeEnd> {
  const here = `\\\\.\\pipe\\${name}`;
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(here, () => done());
  });
  const sid = capabilityNamed(`pipe ${name}`);
  openPipeTo(here, sid);
  // by the system's own name: in the run `\\.\pipe\` leads to the container's pipes
  return { pipe: `\\\\?\\GLOBALROOT\\Device\\NamedPipe\\${name}`, sid };
}

function join(a: net.Socket, b: net.Socket) {
  a.pipe(b).pipe(a);
  for (const [x, y] of [
    [a, b],
    [b, a],
  ] as const) {
    x.on('error', () => y.destroy());
    x.on('close', () => y.destroy());
  }
}

/** The way out of a run: every connection goes to this loopback port, an egress of the executor's. */
export async function wayOut(name: string, port: number): Promise<Channel> {
  const server = net.createServer((run) => join(run, net.connect(port, '127.0.0.1')));
  const end = await listen(server, name);
  return { end, close: () => server.close() };
}

/** The way in to a service of a run: a loopback port here, each connection taken by the run. */
export async function wayIn(name: string): Promise<Channel & { port: number }> {
  const idle: net.Socket[] = [];
  const waiting: ((run: net.Socket) => void)[] = [];
  const pipe = net.createServer((run) => {
    const next = waiting.shift();
    if (next) return next(run);
    idle.push(run);
    const gone = () => {
      const i = idle.indexOf(run);
      if (i >= 0) idle.splice(i, 1);
    };
    run.on('error', gone);
    run.on('close', gone);
    // the run says nothing before it is called; reading is what tells that it has gone
    run.resume();
  });
  const door = net.createServer((call) => {
    call.on('error', () => {});
    const run = idle.shift();
    if (run) return join(call, run);
    const take = (r: net.Socket) => {
      clearTimeout(late);
      if (call.destroyed) idle.push(r);
      else join(call, r);
    };
    const late = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1);
      call.destroy();
    }, TAKE_MS);
    waiting.push(take);
  });
  const end = await listen(pipe, name);
  await new Promise<void>((done) => door.listen(0, '127.0.0.1', () => done()));
  return {
    end,
    port: (door.address() as net.AddressInfo).port,
    close() {
      door.close();
      pipe.close();
      for (const run of idle) run.destroy();
    },
  };
}
