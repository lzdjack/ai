// 拿插件清单里的例子出题（docs/10 §7.3）：每条例子说一遍，看 AI 选的是不是写着这条例子的那个功能、参数对不对。
// 题目跟着清单走，不进题库，也不写成绩单。接插件的是一个什么都回「好了」的假服务：考的是选得对不对，不是插件做得对不对。
import fs from 'node:fs';
import type { TestPlugin } from '../../../../fixtures/plugin-service/index.ts';
import { VISITS_MANIFEST, type Pluggable } from './action-bench.ts';
import type { TalkQuestion } from './exam-paper.ts';

interface Capability {
  name: string;
  kind: string;
  read_only?: boolean;
  app_only?: boolean;
  examples?: { say: string; args: Record<string, unknown> }[];
}
interface Manifest extends Pluggable {
  ui_scopes?: string[];
  host_scopes?: string[];
  contributes: { capabilities: Capability[] };
}

/** 一份清单，或者一个市场文件：里面的插件一起装上，AI 要在它们中间选 */
function manifestsIn(file: string): Manifest[] {
  const x = JSON.parse(fs.readFileSync(file, 'utf8')) as
    Manifest | { plugins: { manifest?: Manifest }[] };
  if (!('plugins' in x)) return [x];
  // 主题这样没有功能的、清单不在市场文件里的，没有例子可考
  return x.plugins
    .map((p) => p.manifest)
    .filter((m): m is Manifest => !!m?.contributes?.capabilities);
}

/** 只留 AI 选得到的功能（`command` 只有人能点）；它的界面、设置和要的数据，考试时用不上 */
function forExam({ contributes, ...m }: Manifest): Manifest {
  const capabilities = contributes.capabilities.filter((c) => c.kind === 'tool' && !c.app_only);
  return { ...m, ui_scopes: [], host_scopes: [], contributes: { capabilities } };
}

export function pluginExam(file: string | undefined) {
  const all = (file ? manifestsIn(file) : [VISITS_MANIFEST as unknown as Manifest])
    .map(forExam)
    .filter((m) => m.contributes.capabilities.length);
  const questions = all.flatMap((m) =>
    m.contributes.capabilities.flatMap((c) =>
      (c.examples ?? []).map(({ say, args }, i): TalkQuestion => {
        const call = { does: `${m.id}.${c.name}`, args };
        return {
          id: `${call.does}#${i + 1}`,
          kind: 'plain',
          say,
          should: c.read_only ? { look: [call] } : { do: [call] },
        };
      }),
    ),
  );
  /** 演示空间自带的那个不用再放一遍 */
  const served = all
    .filter((m) => m.id !== VISITS_MANIFEST.id)
    .map(
      (manifest) =>
        ({
          manifest,
          deploy: { run: 'demo/exam:1', port: 8080, env: [] },
          onCall: () => ({ content: [{ type: 'text', text: '好了' }] }),
        }) as unknown as TestPlugin,
    );
  return { manifests: all, questions, served };
}
