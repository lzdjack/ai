// 一个会话里的每一步（一次模型请求、一次工具调用）都从门口过。发版排空时关门：新的一步停在门口，已经开始的
// 做完，数到零就能把会话交出去，不用等整个回合。
export interface StepDoor {
  /** 门关着就等，直到 `signal` 中止（实例关闭时都会中止）；返回的函数在这一步结束时调用 */
  enter(signal: AbortSignal | undefined): Promise<() => void>;
  /** 这一步已经算开始了，只登记，不等 */
  begin(): () => void;
  close(): void;
  readonly inside: number;
}

export function stepDoor(onLeave: () => void): StepDoor {
  let inside = 0;
  let closed = false;
  const begin = () => {
    inside++;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      inside--;
      onLeave();
    };
  };
  return {
    begin,
    async enter(signal) {
      signal?.throwIfAborted();
      if (closed)
        await new Promise<never>((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true }),
        );
      return begin();
    },
    close: () => void (closed = true),
    get inside() {
      return inside;
    },
  };
}
