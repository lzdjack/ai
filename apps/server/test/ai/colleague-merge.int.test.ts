// 两个没有单号的任务合成一件做：过一遍共用的检查。代码怎么保住、合不成怎么办，看 merge.int.test.ts。
import { mergeTask } from '../../src/actions/colleague/tasks.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([mergeTask]);
