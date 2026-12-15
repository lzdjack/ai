// 服务端电脑跑在 K8s 上（AC5-3）：同一套提供方测试见 server-computer-suite.ts，另外看网络策略关住了电脑：别的
// Pod 连不到它的中继。只在指明了本机集群时跑（CC_TEST_K8S_CONTEXT，如 OrbStack 的 orbstack、kind 的 kind-xxx），
// 免得在当前上下文指着的真集群上建东西；每次一个新的命名空间，跑完删掉。开发机没装 gVisor，用 runc。
import crypto from 'node:crypto';
import path from 'node:path';
import { CoreV1Api, KubeConfig } from '@kubernetes/client-node';
import { afterAll } from 'vitest';
import { COMPUTER_LABEL } from '../src/service/computer-inside.ts';
import { k8sProvider } from '../src/service/k8s-provider.ts';
import { serverComputerSuite } from './server-computer-suite.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const context = process.env.CC_TEST_K8S_CONTEXT;
const namespace = `cc-test-${crypto.randomBytes(4).toString('hex')}`;

const core = (() => {
  if (!context) return null;
  const kc = new KubeConfig();
  kc.loadFromDefault();
  kc.setCurrentContext(context);
  return kc.makeApiClient(CoreV1Api);
})();

afterAll(async () => {
  await core?.deleteNamespace({ name: namespace }).catch(() => undefined);
});

serverComputerSuite(
  core
    ? {
        title: 'K8s 上的服务端电脑',
        name: 'k8s',
        provider: k8sProvider({
          runtime: 'runc',
          runtimeClass: null,
          namespace,
          context: context!,
          image: null,
          diskGb: 1,
          storageClass: null,
          executorDir: REPO,
        }),
        alive: async (env) =>
          (
            await core.listNamespacedPod({
              namespace,
              labelSelector: `${COMPUTER_LABEL}=${env}`,
            })
          ).items.some((p) => !p.metadata?.deletionTimestamp),
      }
    : null,
  'K8s 上的服务端电脑（没设 CC_TEST_K8S_CONTEXT，跳过）',
);
