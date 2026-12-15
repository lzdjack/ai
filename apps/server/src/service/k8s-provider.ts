// `k8s` 提供方（docs/06 §16.8、§16.14，AC5-3）：客户自部署在 K8s 上时用，默认 gVisor，有 KVM 节点可选 Kata。
// 一台服务端电脑 = 一个 Pod（执行器）+ 它的中继（一个 Pod 和一个 Service）+ 一块盘（PVC，按 subPath 分成工作目录、
// HOME、执行器的钥匙和账本）+ 两条网络策略。每次醒来新建 Pod（根只读、不自动重启），休眠删 Pod 留盘，回收连盘删。
// 电脑里面的样子和 docker 一样（computer-inside.ts）。
// 隔离：
// - 网络策略：电脑只能连自己的中继（8080、3128），谁也连不进来；中继只让自己那台电脑连。电脑连不到集群 DNS，中继的
//   地址用 hostAliases 写进 /etc/hosts。集群的网络插件要支持网络策略，不支持的话电脑能直接连外面（部署说明里写）。
// - 不挂 K8s 的访问令牌、不注入 Service 的环境变量；执行器只留切换用户等几项能力，命令以普通用户跑。
// - 镜像里没有 init 进程：共享进程空间，让 Pod 的 pause 进程当 1 号进程收尸。
// 开发时（本机 OrbStack / kind）执行器源码和中继脚本从宿主目录只读挂进去，镜像用本机 Docker 现建的；正式部署镜像由
// 镜像仓库给（CC_COMPUTER_K8S_IMAGE）。
import path from 'node:path';
import {
  ApiException,
  CoreV1Api,
  KubeConfig,
  NetworkingV1Api,
  type V1NetworkPolicy,
  type V1Pod,
  type V1Volume,
  type V1VolumeMount,
} from '@kubernetes/client-node';
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import {
  COMPUTER_LABEL,
  EXECUTOR,
  EXECUTOR_CAPS,
  EXECUTOR_MAIN,
  HOME,
  RELAY,
  ROOT,
  SYS_DIR,
  executorEnv,
  localSandboxImage,
  refOf,
  relayForwards,
  sandboxDir,
} from './computer-inside.ts';
import type { EnvCapabilities, EnvProvider } from './env-provider.ts';

export interface K8sProviderSettings {
  /** 电脑跑在哪个运行时：gvisor、kata（microVM，要 KVM 节点）、runc（只给本机开发，成员之间隔离较弱） */
  runtime: 'gvisor' | 'kata' | 'runc';
  /** 集群里这个运行时的 RuntimeClass 名字；runc 不用 */
  runtimeClass: string | null;
  namespace: string;
  /** kubeconfig 里用哪个上下文；不填：集群里跑就用 Pod 自己的身份，否则用当前上下文 */
  context: string | null;
  /** 镜像仓库里的电脑镜像；不填用本机 Docker 现建的代码沙箱镜像（只在本机开发时） */
  image: string | null;
  /** 每台电脑的盘多大（GB），用哪种存储；不填用集群默认的 */
  diskGb: number;
  storageClass: string | null;
  /** 仓库根：开发时执行器源码和中继脚本从这里挂进去 */
  executorDir: string;
}

const ROLE = 'cloudcraft.role';
const RELAY_PORTS = [8080, 3128];
/** 中继、Service、盘、网络策略都跟着电脑的名字起 */
const names = (ref: string) => ({
  relay: `${ref}-relay`,
  disk: `${ref}-disk`,
  policy: ref,
  relayPolicy: `${ref}-relay`,
});

const ISOLATION: Record<K8sProviderSettings['runtime'], ComputerIsolation> = {
  gvisor: 'gvisor',
  kata: 'microvm',
  runc: 'container',
};

const missing = (e: unknown) => e instanceof ApiException && e.code === 404;
const taken = (e: unknown) => e instanceof ApiException && e.code === 409;

export function k8sProvider(s: K8sProviderSettings): EnvProvider {
  const kc = new KubeConfig();
  kc.loadFromDefault();
  if (s.context) kc.setCurrentContext(s.context);
  const core = kc.makeApiClient(CoreV1Api);
  const net = kc.makeApiClient(NetworkingV1Api);
  const ns = s.namespace;
  const local = s.image ? null : localSandboxImage(s.executorDir);
  const image = s.image ?? local!.image;
  const pull = s.image ? 'IfNotPresent' : 'Never';
  const caps: EnvCapabilities = { isolation: ISOLATION[s.runtime], suspend: 'disk' };
  const runtimeClassName = s.runtime === 'runc' ? undefined : (s.runtimeClass ?? s.runtime);
  const labels = (envId: string, role: 'computer' | 'relay') => ({
    [COMPUTER_LABEL]: envId,
    [ROLE]: role,
  });

  let nsReady: Promise<void> | null = null;
  /** 命名空间不在就建（部署时一般已经建好，没权限建也不算错） */
  const ensureNamespace = () =>
    (nsReady ??= core.createNamespace({ body: { metadata: { name: ns } } }).then(
      () => undefined,
      (e: unknown) => {
        if (!taken(e) && !(e instanceof ApiException && e.code === 403)) throw e;
      },
    )).catch((e: unknown) => {
      nsReady = null;
      throw e;
    });

  async function podState(name: string): Promise<'running' | 'stopped' | 'missing'> {
    try {
      const p = await core.readNamespacedPod({ name, namespace: ns });
      if (p.metadata?.deletionTimestamp) return 'stopped';
      // still being scheduled or pulled counts as on its way: a second ensure must not start it over
      return p.status?.phase === 'Running' || p.status?.phase === 'Pending' ? 'running' : 'stopped';
    } catch (e) {
      if (missing(e)) return 'missing';
      throw e;
    }
  }

  /** 删掉 Pod 并等它真没了：同名的新 Pod 要等旧的删完才建得出来 */
  async function gone(name: string) {
    try {
      await core.deleteNamespacedPod({ name, namespace: ns, gracePeriodSeconds: 0 });
    } catch (e) {
      if (!missing(e)) throw e;
      return;
    }
    for (let i = 0; i < 150 && (await podState(name)) !== 'missing'; i++)
      await new Promise((r) => setTimeout(r, 200));
  }

  /** 等中继能连了再起电脑：执行器一起来就要经它登记，连不上就退出，Pod 不会自己重启 */
  async function relayReady(name: string) {
    for (let i = 0; i < 300; i++) {
      const p = await core.readNamespacedPod({ name, namespace: ns });
      if (p.status?.phase === 'Failed' || p.status?.phase === 'Succeeded')
        throw new Error(`relay ${name} ended: ${p.status.phase}`);
      if (p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`relay ${name} not ready in 60s`);
  }

  const quiet = (p: Promise<unknown>) =>
    p.then(
      () => undefined,
      (e: unknown) => {
        if (!missing(e)) throw e;
      },
    );

  /** 电脑、它的中继和网络策略都删掉（盘留着） */
  async function down(ref: string) {
    const n = names(ref);
    await gone(ref);
    await gone(n.relay);
    await quiet(core.deleteNamespacedService({ name: n.relay, namespace: ns }));
    await quiet(net.deleteNamespacedNetworkPolicy({ name: n.policy, namespace: ns }));
    await quiet(net.deleteNamespacedNetworkPolicy({ name: n.relayPolicy, namespace: ns }));
  }

  /** 开发时从宿主目录挂进去的东西；正式镜像里自带 */
  const hostMounts = (files: { name: string; host: string; at: string }[]) =>
    local
      ? {
          volumes: files.map((f): V1Volume => ({ name: f.name, hostPath: { path: f.host } })),
          mounts: files.map((f): V1VolumeMount => ({
            name: f.name,
            mountPath: f.at,
            readOnly: true,
          })),
        }
      : { volumes: [], mounts: [] };

  const policies = (envId: string, ref: string): V1NetworkPolicy[] => {
    const n = names(ref);
    return [
      {
        // the computer reaches its own relay and nothing else; nothing reaches it
        metadata: { name: n.policy, labels: { [COMPUTER_LABEL]: envId } },
        spec: {
          podSelector: { matchLabels: labels(envId, 'computer') },
          policyTypes: ['Ingress', 'Egress'],
          ingress: [],
          egress: [
            {
              to: [{ podSelector: { matchLabels: labels(envId, 'relay') } }],
              ports: RELAY_PORTS.map((port) => ({ protocol: 'TCP', port })),
            },
          ],
        },
      },
      {
        // only its own computer reaches the relay: another computer can't borrow its token
        metadata: { name: n.relayPolicy, labels: { [COMPUTER_LABEL]: envId } },
        spec: {
          podSelector: { matchLabels: labels(envId, 'relay') },
          policyTypes: ['Ingress'],
          ingress: [{ _from: [{ podSelector: { matchLabels: labels(envId, 'computer') } }] }],
        },
      },
    ];
  };

  return {
    name: 'k8s',
    capabilities: () => caps,
    async status(ref) {
      return podState(ref);
    },
    async ensure(envId, spec, connect) {
      const ref = refOf(envId);
      const n = names(ref);
      if ((await podState(ref)) === 'running' && (await podState(n.relay)) === 'running')
        return ref;
      await ensureNamespace();
      await local?.ready();
      // a computer that stopped (its executor ended) goes, with its relay; the disk stays
      await down(ref);

      for (const body of policies(envId, ref))
        await net.createNamespacedNetworkPolicy({ namespace: ns, body });

      const relayMounts = hostMounts([
        {
          name: 'relay',
          host: path.join(sandboxDir(s.executorDir), 'egress-relay.mjs'),
          at: '/relay.mjs',
        },
      ]);
      await core.createNamespacedPod({
        namespace: ns,
        body: {
          metadata: { name: n.relay, labels: labels(envId, 'relay') },
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            containers: [
              {
                name: 'relay',
                image,
                imagePullPolicy: pull,
                command: ['node', '/relay.mjs'],
                env: [
                  { name: 'RELAY_FORWARDS', value: relayForwards(connect) },
                  { name: 'RELAY_TOKEN', value: connect.egress.token },
                ],
                ports: RELAY_PORTS.map((containerPort) => ({ containerPort })),
                // ready once it listens: the computer starts only after that
                readinessProbe: { tcpSocket: { port: 8080 }, periodSeconds: 1 },
                securityContext: {
                  runAsUser: 1000,
                  runAsGroup: 1000,
                  runAsNonRoot: true,
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ['ALL'] },
                },
                resources: { limits: { memory: '128Mi', cpu: '250m' } },
                volumeMounts: relayMounts.mounts,
              },
            ],
            volumes: relayMounts.volumes,
          },
        },
      });
      const svc = await core.createNamespacedService({
        namespace: ns,
        body: {
          metadata: { name: n.relay, labels: labels(envId, 'relay') },
          spec: {
            selector: labels(envId, 'relay'),
            ports: RELAY_PORTS.map((port) => ({ name: `p${port}`, port, targetPort: port })),
          },
        },
      });

      await relayReady(n.relay);

      try {
        await core.createNamespacedPersistentVolumeClaim({
          namespace: ns,
          body: {
            metadata: { name: n.disk, labels: { [COMPUTER_LABEL]: envId } },
            spec: {
              accessModes: ['ReadWriteOnce'],
              ...(s.storageClass ? { storageClassName: s.storageClass } : {}),
              resources: { requests: { storage: `${s.diskGb}Gi` } },
            },
          },
        });
      } catch (e) {
        if (!taken(e)) throw e;
      }

      const executorMounts = hostMounts([{ name: 'executor', host: s.executorDir, at: EXECUTOR }]);
      const disk = (subPath: string, mountPath: string): V1VolumeMount => ({
        name: 'disk',
        subPath,
        mountPath,
      });
      await core.createNamespacedPod({
        namespace: ns,
        body: {
          metadata: { name: ref, labels: labels(envId, 'computer') },
          spec: {
            restartPolicy: 'Never',
            runtimeClassName,
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            shareProcessNamespace: true,
            // no cluster DNS for the computer: the relay by its address
            hostAliases: [{ ip: svc.spec!.clusterIP!, hostnames: [RELAY] }],
            containers: [
              {
                name: 'computer',
                image,
                imagePullPolicy: pull,
                command: ['node', EXECUTOR_MAIN],
                workingDir: ROOT,
                env: Object.entries(executorEnv(connect, caps.isolation)).map(([name, value]) => ({
                  name,
                  value,
                })),
                securityContext: {
                  runAsUser: 0,
                  runAsGroup: 0,
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ['ALL'], add: EXECUTOR_CAPS },
                },
                resources: {
                  requests: { memory: `${spec.memoryMb}Mi`, cpu: '250m' },
                  limits: { memory: `${spec.memoryMb}Mi`, cpu: String(spec.cpus) },
                },
                volumeMounts: [
                  disk('work', ROOT),
                  disk('home', HOME),
                  disk('sys', SYS_DIR),
                  { name: 'tmp', mountPath: '/tmp' },
                  ...executorMounts.mounts,
                ],
              },
            ],
            volumes: [
              { name: 'disk', persistentVolumeClaim: { claimName: n.disk } },
              { name: 'tmp', emptyDir: { sizeLimit: '1Gi' } },
              ...executorMounts.volumes,
            ],
          },
        } satisfies V1Pod,
      });
      return ref;
    },
    async suspend(ref) {
      await down(ref);
    },
    async destroy(ref) {
      await down(ref);
      await quiet(
        core.deleteNamespacedPersistentVolumeClaim({ name: names(ref).disk, namespace: ns }),
      );
    },
  };
}
