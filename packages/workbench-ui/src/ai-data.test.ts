import { describe, expect, it } from 'vitest';
import { newestRead } from './ai-data.ts';

/** 每次读都由测试决定什么时候回来 */
function setup() {
  const replies: ((x: string) => void)[] = [];
  const list: string[] = [];
  const reload = newestRead(
    () => new Promise<string>((done) => void replies.push(done)),
    (x) => list.push(x),
  );
  return { reload, replies, list };
}

describe('会话列表重读（newestRead）', () => {
  it('第一次一直没有回应，第二次照样读到', async () => {
    const { reload, replies, list } = setup();
    void reload();
    const second = reload();
    expect(replies).toHaveLength(2);
    replies[1]!('第二次');
    await second;
    expect(list).toEqual(['第二次']);
  });

  it('先发的后回来，不盖掉新的', async () => {
    const { reload, replies, list } = setup();
    const both = [reload(), reload()];
    replies[1]!('第二次');
    await both[1];
    replies[0]!('第一次');
    await both[0];
    expect(list).toEqual(['第二次']);
  });

  it('等完一次，自己那次或更新的结果已经在列表里', async () => {
    const { reload, replies, list } = setup();
    const first = reload();
    const second = reload();
    replies[0]!('第一次');
    await first;
    expect(list).toEqual(['第一次']);
    replies[1]!('第二次');
    await second;
    expect(list).toEqual(['第一次', '第二次']);
  });
});
