// 出网中继（docs/06 §16.2 D9、§16.8、§16.13，AC4d-3）。跑在单独的容器里：一只脚在被关起来的那一方（服务端电脑、
// 执行器上的插件）的 --internal 内部网络（那一方只连得到它），一只脚在能到宿主机的网络。只转发字节，不看内容：
//   RELAY_FORWARDS  逗号分隔的「监听端口=上游 host:port」或「监听端口=unix:套接字路径」。服务端电脑：8080 → 网关，
//                   3128 → 出口代理；插件：3128 → 执行器给它开的出口，服务端口 → 插件容器（执行器经发布在本机回环的
//                   端口调它）。Linux 原生 Docker 上容器连不到宿主机只听本机的端口，执行器把出口放在挂进来的
//                   套接字上（unix:）。
//   RELAY_TOKEN     可选。给了，转到 3128 的每条连接先写一行 `CC-EGRESS <令牌>`，出口代理凭它认出是哪台电脑。
//                   令牌只在中继这里，电脑里拿不到，所以电脑冒充不了别的电脑。
import net from 'node:net';

const token = process.env.RELAY_TOKEN ?? '';
const forwards = (process.env.RELAY_FORWARDS ?? '')
  .split(',')
  .filter(Boolean)
  .map((f) => {
    const [listen, upstream = ''] = f.split('=');
    if (upstream.startsWith('unix:')) return { listen: Number(listen), path: upstream.slice(5) };
    const i = upstream.lastIndexOf(':');
    return {
      listen: Number(listen),
      host: upstream.slice(0, i),
      port: Number(upstream.slice(i + 1)),
    };
  });
if (!forwards.length || forwards.some((f) => !f.listen || !(f.path || (f.host && f.port)))) {
  console.error('egress relay: RELAY_FORWARDS is required, as port=host:port or port=unix:path,…');
  process.exit(1);
}

function forward({ listen, host, port, path }) {
  const first = token && listen === 3128 ? `CC-EGRESS ${token}\n` : null;
  return net
    .createServer((client) => {
      const to = path ? { path } : { port, host };
      const up = net.connect(to, () => {
        if (first) up.write(first);
        client.pipe(up);
        up.pipe(client);
      });
      const end = () => {
        client.destroy();
        up.destroy();
      };
      client.on('error', end);
      up.on('error', end);
      client.on('close', end);
      up.on('close', end);
    })
    .listen(listen);
}

let up = 0;
for (const f of forwards)
  forward(f).on('listening', () => ++up === forwards.length && console.log('relay listening'));
