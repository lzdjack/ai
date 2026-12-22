// 在本目录里直接跑 vitest 时也用根目录那份配置（超时 30 秒、清掉 git 变量）。没有这一份就落回默认的 5 秒，
// 几千次库往返的集成用例会偶发超时（docs/07 DP13g）。
import path from 'node:path';
import { mergeConfig } from 'vitest/config';
import root from '../../vitest.config.ts';

export default mergeConfig(root, { root: path.resolve(import.meta.dirname, '../..') });
