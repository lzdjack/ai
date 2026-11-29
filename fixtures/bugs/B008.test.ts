import { describe, expect, it } from 'vitest';
import { filterApprovals } from '../pages/approvals/filter';
import type { Approval } from '../types';

const item = (id: string, title: string, applicant_name: string) =>
  ({ id, title, applicant_name, status: 'pending' }) as Approval;
const list = [item('1', '差旅报销 #1', '张三'), item('2', '采购申请 #2', '李四'), item('3', '差旅报销 #3', '王五')];
const ids = (keyword: string) => filterApprovals(list, { status: 'all', keyword }).map((a) => a.id);

describe('B008 按申请人搜索', () => {
  it('申请人和标题都能只输一部分', () => {
    expect(ids('张')).toEqual(['1']);
    expect(ids('四')).toEqual(['2']);
    expect(ids(' 王五 ')).toEqual(['3']);
    expect(ids('差旅')).toEqual(['1', '3']);
    expect(filterApprovals(list, { status: 'approved', keyword: '张' })).toEqual([]);
  });
});
