// 单机部署带不带官方集成服务（docs/07 §4.7）：什么时候起、什么时候跳过，以及它出问题时不拖累核心、不漏密钥。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { applyIntegrations, planIntegrations, type IntegrationsTools } from './integrations.ts';

const MARKET = 'http://127.0.0.1:4400/cloudcraft-market.json';
const KEY = 'signing-key-of-this-test';
let root: string;
let dir: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-integrations-'));
  dir = path.join(root, 'cloudcraft-integrations');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/main.ts'), '');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** 记下跑过的命令；`failOn` 里的词出现在命令里就算这条失败 */
function tools(failOn?: string, out = '') {
  const ran: string[] = [];
  const envs: Record<string, string>[] = [];
  const run = (line: string) => {
    ran.push(line);
    const ok = !failOn || !line.includes(failOn);
    return { ok, out: ok ? '' : out };
  };
  const t: IntegrationsTools = {
    pnpm: (_dir, args) => run(`pnpm ${args.join(' ')}`),
    compose: (args, env) => {
      if (env) envs.push(env);
      return run(`compose ${args.join(' ')}`);
    },
    key: () => KEY,
  };
  return { t, ran, envs };
}

describe('官方集成服务跟不跟着 prod:up 起', () => {
  it('代码在、市场指本机：按地址里的端口起，先装依赖和打包', () => {
    const plan = planIntegrations('http://127.0.0.1:4501/cloudcraft-market.json', dir);
    expect(plan).toEqual({ run: true, dir, port: 4501, origin: 'http://127.0.0.1:4501' });
    const { t, ran, envs } = tools();
    expect(applyIntegrations(plan, t)).toBeNull();
    expect(ran.map((l) => l.replace(/ --wait .*/, ''))).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'compose --profile integrations up -d',
    ]);
    expect(envs[0]).toEqual({
      CC_INTEGRATIONS_DIR: dir,
      CC_INTEGRATIONS_PORT: '4501',
      CC_INTEGRATIONS_URL: 'http://127.0.0.1:4501',
      CC_INTEGRATIONS_KEY: KEY,
    });
    expect(ran.join('\n')).not.toContain(KEY);
  });

  it.each([
    ['留空', ' ', () => dir],
    ['指向别的机器', 'https://market.example.com/cloudcraft-market.json', () => dir],
    ['指本机的另一个市场', 'http://127.0.0.1:4400/other.json', () => dir],
    ['不是地址', 'cloudcraft', () => dir],
    ['没有代码', MARKET, () => path.join(root, 'missing')],
  ])('%s：不起，只停掉已有的旧容器', (_name, market, at) => {
    const plan = planIntegrations(market, at());
    expect(plan.run).toBe(false);
    const { t, ran } = tools();
    expect(applyIntegrations(plan, t)).toBeNull();
    expect(ran).toEqual(['compose --profile integrations rm --stop --force integrations']);
  });

  it.each([
    ['install', 1],
    ['build', 2],
    [' up ', 4],
  ])('「%s」失败：不抛错，返回原因，后面的步骤不做，密钥不出现', (step, count) => {
    const { t, ran } = tools(step, `boom ${KEY}`);
    const problem = applyIntegrations(planIntegrations(MARKET, dir), t);
    expect(problem).toContain('boom');
    if (step === ' up ') expect(problem).not.toContain(KEY);
    expect(ran).toHaveLength(count);
  });

  it('算密钥时出错也不抛出来', () => {
    const { t } = tools();
    const broken = {
      ...t,
      key: () => {
        throw new Error('no master key');
      },
    };
    expect(applyIntegrations(planIntegrations(MARKET, dir), broken)).toContain('no master key');
  });
});

it('集成服务的容器只听本机，看不到核心的数据和口令', () => {
  const file = path.join(import.meta.dirname, '../../infra/deploy/compose.yaml');
  const s = parse(fs.readFileSync(file, 'utf8'), { merge: true }).services.integrations;
  expect(s.profiles).toEqual(['integrations']);
  expect(s.environment.CI_HOST).toBe('127.0.0.1');
  expect(s.volumes).toEqual(['${CC_INTEGRATIONS_DIR:-/nonexistent}:/integrations:ro']);
  expect(JSON.stringify(s)).not.toMatch(/CC_DATA_DIR|CC_PG_/);
  expect(s.cap_drop).toEqual(['ALL']);
});
