// ownerOf 负责人三条规则单测（docs/06 §16.18.9、§16.18.14）：
// 1. 有负责人（任何 source）→ 取负责人；
// 2. 没有负责人、项目设 fallback → 取兜底人；
// 3. 都没有 → null（绝不再回退到创建人）。
import { describe, expect, it } from 'vitest';
import { pickOwner } from './ticket-owner.ts';

describe('ownerOf 三条规则（06 §16.18.9）', () => {
  it('规则 1：有负责人时始终取负责人，不管项目策略是 wait 还是 fallback', () => {
    expect(
      pickOwner({
        firstAssigneeId: 'user-assignee',
        noOwnerPolicy: 'wait',
        fallbackOwnerUserId: null,
      }),
    ).toBe('user-assignee');
    expect(
      pickOwner({
        firstAssigneeId: 'user-assignee',
        noOwnerPolicy: 'fallback',
        fallbackOwnerUserId: 'user-fallback',
      }),
    ).toBe('user-assignee');
  });

  it('规则 2：没有负责人且项目策略为 fallback 时取兜底人', () => {
    expect(
      pickOwner({
        firstAssigneeId: null,
        noOwnerPolicy: 'fallback',
        fallbackOwnerUserId: 'user-fallback',
      }),
    ).toBe('user-fallback');
  });

  it('规则 3：没有负责人且策略为 wait（或兜底人不可用）时返回 null，不兜底创建人', () => {
    expect(
      pickOwner({
        firstAssigneeId: null,
        noOwnerPolicy: 'wait',
        fallbackOwnerUserId: null,
      }),
    ).toBeNull();
    expect(
      pickOwner({
        firstAssigneeId: null,
        noOwnerPolicy: 'wait',
        fallbackOwnerUserId: 'user-fallback',
      }),
    ).toBeNull();
    expect(
      pickOwner({
        firstAssigneeId: null,
        noOwnerPolicy: 'fallback',
        fallbackOwnerUserId: null,
      }),
    ).toBeNull();
  });
});
