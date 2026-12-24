// Runs inside an AppContainer, in place of the program it is given, for one that lives on or goes out
// (docs/06 §5.3): a container reaches no port of the computer it is on, and the computer none of its
// ports. What it may use is a named pipe the executor opened to it (windows-channel.ts). So this
// listens on a port in there and passes each connection on to the way out, and brings what comes for
// the service it runs to the service's port. It decides nothing: what may be reached is up to the other
// end. It has the program's stdio, and ends with it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const c = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
// the program's own values are in it
fs.rmSync(process.argv[2]);

/** both ways; when one side is gone, so is the other */
function join(a, b) {
  a.pipe(b).pipe(a);
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    x.on('error', () => y.destroy());
    x.on('close', () => y.destroy());
  }
}

/** to the pipe; again when all its ends are taken for a moment */
function dial(pipe, tries, done) {
  const s = net.connect(pipe);
  s.once('connect', () => {
    s.removeAllListeners('error');
    done(s);
  });
  s.once('error', () => (tries > 0 ? setTimeout(dial, 100, pipe, tries - 1, done) : done(null)));
}

/** one connection always waits at the executor; the first byte on it makes it a call, and the next waits */
function offer() {
  dial(c.serve.pipe, 0, (host) => {
    if (!host) return setTimeout(offer, 500);
    const lost = () => setTimeout(offer, 500);
    host.on('error', () => {});
    host.once('close', lost);
    host.once('data', (first) => {
      host.off('close', lost);
      offer();
      const service = net.connect(c.serve.port, '127.0.0.1');
      service.write(first);
      join(host, service);
    });
  });
}

let port = 0;
if (c.out) {
  const server = net.createServer((run) => {
    run.on('error', () => {});
    dial(c.out.pipe, 50, (out) => (out ? join(run, out) : run.destroy()));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  port = server.address().port;
}
if (c.serve) offer();
const child = spawn(c.argv[0], c.argv.slice(1), {
  stdio: 'inherit',
  windowsHide: true,
  env: Object.fromEntries(
    Object.entries(c.env).map(([k, v]) => [k, v.replaceAll(c.portText, String(port))]),
  ),
});
child.on('error', (e) => {
  console.error(e.message);
  process.exit(127);
});
child.on('exit', (code) => process.exit(code ?? 1));
