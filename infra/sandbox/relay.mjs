// 中继（docs/06 §5.3 第 3 条）。三种起法：
//   macOS / Windows Docker Desktop：跑在单独的容器里，一只脚在本轮的 --internal 内部网络（代码容器只能连到它），
//     一只脚在能到宿主机的网络；
//   Linux 原生 Docker：执行器在宿主机上起它，只听本轮目录里的 Unix 套接字，目录挂进断网的代码容器；
//   进程沙箱：执行器在宿主机上起它，听 127.0.0.1 的空闲端口。
// 只做两件事：逐个请求校验本轮令牌；按路径前缀转发到固定的宿主机上游。其他请求一律拒绝。
//   RELAY_TOKEN   本轮随机令牌（Authorization: Bearer / x-api-key 任一携带）
//   RELAY_SOCKET  Unix 套接字路径（给了就只听它，权限 0600：只有和执行器同一用户的容器能连）
//   RELAY_HOST / RELAY_PORT  不给 RELAY_SOCKET 时的监听地址，默认所有地址的 8080
//   RELAY_WITH_PARENT  给了就在标准输入关上时退出：执行器在宿主机上起它时，执行器没了它也不留下
//   RELAY_ROUTES  前缀=上游，逗号分隔，例如 /llm=http://host.docker.internal:5001,/tools=http://host.docker.internal:5002
import fs from 'node:fs';
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const token = Buffer.from(process.env.RELAY_TOKEN ?? '');
const routes = (process.env.RELAY_ROUTES ?? '')
  .split(',')
  .filter(Boolean)
  .map((r) => {
    const [prefix, upstream] = r.split('=');
    return { prefix, upstream: new URL(upstream) };
  });
if (token.length < 32 || routes.length === 0) {
  console.error('relay: RELAY_TOKEN and RELAY_ROUTES are required');
  process.exit(1);
}

if (process.env.RELAY_WITH_PARENT) {
  process.stdin
    .on('end', () => process.exit(0))
    .on('close', () => process.exit(0))
    .resume();
}

function authorized(req) {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const given = Buffer.from(bearer ?? req.headers['x-api-key'] ?? '');
  return given.length === token.length && timingSafeEqual(given, token);
}

http
  .createServer((req, res) => {
    const route = routes.find((r) => req.url === r.prefix || req.url.startsWith(`${r.prefix}/`));
    if (!route || !authorized(req)) {
      res.writeHead(route ? 401 : 404).end();
      return;
    }
    const upstream = http.request(
      {
        host: route.upstream.hostname,
        port: route.upstream.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: route.upstream.host },
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  })
  .listen(...listenAt(), function () {
    if (process.env.RELAY_SOCKET) fs.chmodSync(process.env.RELAY_SOCKET, 0o600);
    console.log(`relay listening on ${process.env.RELAY_SOCKET ?? this.address().port}`);
  });

function listenAt() {
  if (process.env.RELAY_SOCKET) return [process.env.RELAY_SOCKET];
  return [Number(process.env.RELAY_PORT ?? 8080), process.env.RELAY_HOST];
}
