import { describe, expect, it } from 'vitest';
import { paginate } from '../pages/approvals/pagination';

const n = (count: number) => Array.from({ length: count }, (_, i) => i);

describe('B007 整页时的页数', () => {
  it('正好整页时不多出空白页', () => {
    expect(paginate(n(10), 1, 10)).toMatchObject({ pages: 1, total: 10 });
    expect(paginate(n(20), 1, 10).pages).toBe(2);
    expect(paginate(n(20), 3, 10)).toMatchObject({ page: 2, items: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] });
    expect(paginate(n(21), 1, 10).pages).toBe(3);
  });
});
