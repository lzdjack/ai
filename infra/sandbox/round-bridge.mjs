// 回合桥（docs/06 §5.3 第 3 条，Linux 原生 Docker 用）。
// 代码容器是 --network=none，只有回环；宿主机把本轮中继的 Unix 套接字挂进来。
// 这个小脚本在容器里听 127.0.0.1:8080，把每条连接原样接到套接字上（令牌由宿主机上的中继查），
// 听上以后再起本次运行的命令，命令退出它就带同样的退出码退出。
//   用法：node round-bridge.mjs <套接字路径> <命令> [参数…]
import net from 'node:net';
import { spawn } from 'node:child_process';

const [socketPath, command, ...args] = process.argv.slice(2);
if (!socketPath || !command) {
  console.error('round-bridge: usage: round-bridge.mjs <socket> <command> [args...]');
  process.exit(2);
}

const server = net.createServer((conn) => {
  const up = net.connect(socketPath);
  conn.pipe(up).pipe(conn);
  conn.on('error', () => up.destroy());
  up.on('error', () => conn.destroy());
});
server.on('error', (e) => {
  console.error(`round-bridge: ${e.message}`);
  process.exit(2);
});
server.listen(8080, '127.0.0.1', () => {
  const child = spawn(command, args, { stdio: 'inherit' });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 128 : 1)));
});
