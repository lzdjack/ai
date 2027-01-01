// 事项的种类，停用、删、回到以前的一版：过一遍共用的检查（和 kinds.int.test.ts 分开，同时跑）。
import { kindSwitch, kindDelete, kindRevert } from '../../src/actions/item/kinds.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([kindSwitch, kindDelete, kindRevert]);
