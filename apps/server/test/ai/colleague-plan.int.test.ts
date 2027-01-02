// 先看计划的两个操作（docs/10 §17.15）：过一遍共用的检查。拦没拦住、点头以后怎么接着做，看 plan.int.test.ts。
import { agreePlan, planFirst } from '../../src/actions/colleague/plans.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([agreePlan, planFirst]);
