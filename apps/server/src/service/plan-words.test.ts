import { expect, it } from 'vitest';
import { wantsPlan } from './plan-words.ts';

it.each([
  '导出加一列部门，先给我看计划',
  '先出个方案，我看了再动手',
  '先别改代码，把计划列出来',
  '给我看下计划再改',
  '这个改动大，先写方案给我过一眼',
  '动手之前把计划发我',
  '先看计划',
  'Show me the plan first',
  'Before you change anything, show me a plan',
])('说了先看计划：%s', (s) => expect(wantsPlan(s)).toBe(true));

it.each([
  '导出加一列部门',
  '不用先看计划，直接做吧',
  '不用看计划了，做吧',
  '别写方案了，先修好再说',
  '计划列表页先加一个筛选',
  '先把计划表的导出修好',
  '新建计划的按钮点了没反应',
  '先看看为什么打不开',
  'Fix the plan page first',
  "No need to show me a plan first, don't write a plan",
])('没说：%s', (s) => expect(wantsPlan(s)).toBe(false));
