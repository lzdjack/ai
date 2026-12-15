// 服务端电脑的中继（docs/06 §16.2 D9、§16.8，AC4d-3）。每台电脑一个，跑在单独的容器里：一只脚在这台电脑的
// --internal 内部网络（电脑只连得到它），一只脚在能到宿主机的网络。只做两件事，都只是转发字节：
//   8080 → 网关（电脑里的执行器连回服务端）
//   3128 → 出口代理；每条连接先写一行 `CC-EGRESS <令牌>`，出口代理凭它认出是哪台电脑。令牌只在中继这里，
//          电脑里拿不到，所以电脑冒充不了别的电脑。
//   RELAY_GATEWAY  host:port      RELAY_EGRESS  host:port      RELAY_TOKEN  这台电脑的出口令牌
import net from 'node:net';

const [gwHost, gwPort] = (process.env.RELAY_GATEWAY ?? '').split(':');
const [egHost, egPort] = (process.env.RELAY_EGRESS ?? '').split(':');
const token = process.env.RELAY_TOKEN ?? '';
if (!gwPort || !egPort || !token) {
  console.error('egress relay: RELAY_GATEWAY, RELAY_EGRESS and RELAY_TOKEN are required');
  process.exit(1);
}

function forward(port, host, upstreamPort, first) {
  return net
    .createServer((client) => {
      const up = net.connect(Number(upstreamPort), host, () => {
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
    .listen(port);
}

let up = 0;
const ready = () => ++up === 2 && console.log('relay listening');
forward(8080, gwHost, gwPort, null).on('listening', ready);
forward(3128, egHost, egPort, `CC-EGRESS ${token}\n`).on('listening', ready);
