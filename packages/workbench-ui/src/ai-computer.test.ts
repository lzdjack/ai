// 我的电脑挑选逻辑（06 §16.2 D4 AC8c）：本人登记的电脑在线优先，离线时退到团队执行器 / 服务器上的个人电脑，
// 不把任务工作区误当成个人电脑，没有个人电脑时仍显示离线本机。
import type { ComputerSummary } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { pickMyComputer } from './ai-computer.tsx';

const pc = (
  over: Partial<ComputerSummary> & Pick<ComputerSummary, 'id' | 'kind'>,
): ComputerSummary => ({
  provider: 'runner',
  state: 'online',
  isolation: 'gvisor',
  executor_version: '0.1.0',
  last_active_at: '2026-12-18T05:00:00Z',
  ...over,
});

describe('pickMyComputer（AC8c）', () => {
  it('本人电脑在线时优先选本人电脑', () => {
    const dev = pc({ id: 'dev-1', kind: 'device', provider: 'local-host', state: 'online' });
    const run = pc({ id: 'run-1', kind: 'personal', provider: 'runner', state: 'online' });
    expect(pickMyComputer([run, dev])?.id).toBe('dev-1');
  });

  it('本人电脑离线时切到团队执行器上的个人电脑，不误选任务工作区', () => {
    const dev = pc({ id: 'dev-1', kind: 'device', provider: 'local-host', state: 'offline' });
    const task = pc({
      id: 'task-1',
      kind: 'task',
      provider: 'runner',
      state: 'online',
      last_active_at: '2026-12-18T06:00:00Z',
    });
    const run = pc({
      id: 'run-1',
      kind: 'personal',
      provider: 'runner',
      state: 'suspended',
      last_active_at: '2026-12-18T04:00:00Z',
    });
    expect(pickMyComputer([dev, task, run])?.id).toBe('run-1');
  });

  it('没有个人电脑只有离线本机和任务工作区时，显示离线本机', () => {
    const dev = pc({ id: 'dev-1', kind: 'device', provider: 'local-host', state: 'offline' });
    const task = pc({ id: 'task-1', kind: 'task', provider: 'runner', state: 'online' });
    expect(pickMyComputer([task, dev])?.id).toBe('dev-1');
  });

  it('忽略已移除的电脑', () => {
    const dev = pc({ id: 'dev-1', kind: 'device', provider: 'local-host', state: 'removed' });
    const run = pc({ id: 'run-1', kind: 'personal', provider: 'runner', state: 'online' });
    expect(pickMyComputer([dev, run])?.id).toBe('run-1');
  });
});
