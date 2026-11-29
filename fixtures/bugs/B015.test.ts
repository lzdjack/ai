import { describe, expect, it } from 'vitest';
import { validateApproval } from '../pages/approvals/validate';

const base = { amount: 100, reason: '出差' };

describe('B015 标题前后的空格', () => {
  it('只有空格算没填，前后空格不计入字数', () => {
    expect(validateApproval({ ...base, title: '   ' }).title).toBe('form.title.required');
    expect(validateApproval({ ...base, title: `  ${'报'.repeat(39)}  ` }).title).toBeUndefined();
    expect(validateApproval({ ...base, title: '报'.repeat(41) }).title).toBe('form.title.too_long');
    expect(validateApproval({ ...base, title: ' 差旅 ' })).toEqual({});
  });
});
