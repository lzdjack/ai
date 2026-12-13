// 模拟推送服务（07 M3e）：替 APNs 和 FCM 收核心发来的锁屏推送，记下来给控制台和测试看。
// 假设：APNs 走 POST /3/device/<令牌>（头 apns-topic），FCM 走 HTTP v1 POST /v1/projects/<项目>/messages:send；
// 真实服务的鉴权（APNs 的 JWT、FCM 的 OAuth）这里不校验。令牌以 gone- 开头时回 410，当作 App 已卸载。
// 配了模拟器（CC_SIM_PUSH_SIMULATOR=booted 或设备 UDID）时，APNs 的推送再用 `xcrun simctl push`
// 投到 iOS 模拟器的锁屏上，点开就能走到 App 里。
import { execFile } from 'node:child_process';
import type { FastifyInstance } from 'fastify';

export interface PushDelivery {
  channel: 'apns' | 'fcm';
  token: string;
  topic: string | null;
  payload: unknown;
  at: string;
  /** 投到模拟器的结果：没配模拟器时为 null */
  simulator: 'ok' | 'failed' | null;
}

export class PushSim {
  readonly deliveries: PushDelivery[] = [];

  constructor(private readonly simulator?: string) {}

  private record(d: PushDelivery) {
    this.deliveries.push(d);
    if (this.deliveries.length > 200) this.deliveries.shift();
  }

  private toSimulator(topic: string, payload: unknown): Promise<'ok' | 'failed'> {
    return new Promise((resolve) => {
      const child = execFile(
        'xcrun',
        ['simctl', 'push', this.simulator!, topic, '-'],
        { timeout: 15_000 },
        (err) => resolve(err ? 'failed' : 'ok'),
      );
      child.stdin?.end(JSON.stringify(payload));
    });
  }

  register(app: FastifyInstance): void {
    app.post('/3/device/:token', async (req, reply) => {
      const { token } = req.params as { token: string };
      if (token.startsWith('gone-')) return reply.code(410).send({ reason: 'Unregistered' });
      const topic = req.headers['apns-topic'];
      if (typeof topic !== 'string' || !topic)
        return reply.code(400).send({ reason: 'MissingTopic' });
      const simulator = this.simulator ? await this.toSimulator(topic, req.body) : null;
      this.record({
        channel: 'apns',
        token,
        topic,
        payload: req.body,
        at: new Date().toISOString(),
        simulator,
      });
      return reply.code(200).header('apns-id', crypto.randomUUID()).send();
    });
    app.post('/v1/projects/:project/messages::send', async (req, reply) => {
      const { project } = req.params as { project: string };
      const m = (req.body as { message?: { token?: string } } | null)?.message;
      if (!m?.token) return reply.code(400).send({ error: { status: 'INVALID_ARGUMENT' } });
      if (m.token.startsWith('gone-'))
        return reply.code(404).send({ error: { status: 'NOT_FOUND' } });
      this.record({
        channel: 'fcm',
        token: m.token,
        topic: null,
        payload: req.body,
        at: new Date().toISOString(),
        simulator: null,
      });
      return { name: `projects/${project}/messages/${crypto.randomUUID()}` };
    });
    app.get('/__sim/push', async () => ({ deliveries: this.deliveries.slice(-50) }));
  }
}
