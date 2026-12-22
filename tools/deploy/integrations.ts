// 单机部署里的官方集成服务（docs/06 §16.14，docs/07 §4.7）：代码和核心并排放着、CC_PLUGIN_MARKET 指本机时，
// prod:up 把它一起装好、打包页面、起成 compose.yaml 里的 integrations 容器。它是可选的：哪一步不成，核心照常启动，
// 问题交给 prod:up 在最后报出来。
import fs from 'node:fs';
import path from 'node:path';
import type { RunResult } from '../dev/lib.ts';

const MARKET_PATH = '/cloudcraft-market.json';
const SERVICE = ['--profile', 'integrations'];

export type IntegrationsPlan =
  { run: true; dir: string; port: number; origin: string } | { run: false; why: string };

/** 起不起、起在哪个端口。`market` 是 CC_PLUGIN_MARKET，`dir` 是集成服务的代码目录 */
export function planIntegrations(market: string, dir: string): IntegrationsPlan {
  if (!market.trim()) return { run: false, why: 'CC_PLUGIN_MARKET 留空了，这套部署不带插件市场' };
  const url = URL.parse(market.trim());
  if (
    url?.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== MARKET_PATH
  )
    return { run: false, why: 'CC_PLUGIN_MARKET 指的不是本机的官方集成服务' };
  if (!fs.existsSync(path.join(dir, 'src/main.ts')))
    return { run: false, why: `${dir} 里没有官方集成服务的代码` };
  return { run: true, dir, port: Number(url.port || 80), origin: url.origin };
}

export interface IntegrationsTools {
  /** 在集成服务的目录里跑 pnpm */
  pnpm: (dir: string, args: string[]) => RunResult;
  /** 跑 compose，`env` 是只给集成服务的变量 */
  compose: (args: string[], env?: Record<string, string>) => RunResult;
  /** 预置市场的签名密钥（presetKey），要用时才算 */
  key: () => string;
}

/** 照上面的判断起或停集成服务。不抛错、不退出：返回出了什么问题，没有就是 null */
export function applyIntegrations(plan: IntegrationsPlan, t: IntegrationsTools): string | null {
  let key = '';
  const failed = (what: string, out: string) => {
    const tail = out.trim().split('\n').slice(-20).join('\n');
    return `${what}\n${key ? tail.replaceAll(key, '***') : tail}`;
  };
  try {
    if (!plan.run) {
      const r = t.compose([...SERVICE, 'rm', '--stop', '--force', 'integrations']);
      return r.ok ? null : failed('停掉旧的集成服务没成功', r.out);
    }
    const installed = t.pnpm(plan.dir, ['install', '--frozen-lockfile']);
    if (!installed.ok) return failed('装集成服务的依赖没成功', installed.out);
    const built = t.pnpm(plan.dir, ['build']);
    if (!built.ok) return failed('打包插件页面没成功', built.out);
    key = t.key();
    const env = {
      CC_INTEGRATIONS_DIR: plan.dir,
      CC_INTEGRATIONS_PORT: String(plan.port),
      CC_INTEGRATIONS_URL: plan.origin,
      CC_INTEGRATIONS_KEY: key,
    };
    // 一直起不来的容器会被 Docker 反复重启，--wait 自己等不到头
    const up = ['up', '-d', '--wait', '--wait-timeout', '90', '--force-recreate', '--no-build'];
    const started = t.compose([...SERVICE, ...up, 'integrations'], env);
    if (started.ok) return null;
    const logs = t.compose([...SERVICE, 'logs', '--no-color', '--tail', '20', 'integrations'], env);
    return failed('集成服务没起来', `${started.out}\n${logs.out}`);
  } catch (e) {
    return failed('集成服务没起来', e instanceof Error ? e.message : String(e));
  }
}
