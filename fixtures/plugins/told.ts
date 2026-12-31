// 清单里给人和 AI 看的说明（docs/10 §7.2）是必填的。测别的事的测试插件不关心写了什么，没写的由这里补上；
// 自己写了的照原样。
type Obj = Record<string, unknown>;
const SAID = {
  title: '测试用的能力',
  description: '测试用的能力，做完回一句话。',
  use_when: '测试里要用到它。',
  not_for: '别的都不管。',
  examples: [{ say: '用一下测试插件', args: {} }],
};

export function told<T extends object>(manifest: T): T {
  const m = manifest as T & { about?: Obj; contributes?: Obj & { capabilities?: Obj[] } };
  return {
    ...m,
    about: { does: '测试用的插件。', not_for: '不做别的。', ...m.about },
    ...(m.contributes?.capabilities
      ? {
          contributes: {
            ...m.contributes,
            capabilities: m.contributes.capabilities.map((c) =>
              c.kind === 'event' ? c : { ...SAID, ...c },
            ),
          },
        }
      : {}),
  };
}
