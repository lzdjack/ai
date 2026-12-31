// 装着的插件谁能用、AI 和流程怎么用它：各过一遍共用的检查。
import { aiTools, approve, noConfirm, whoCan } from '../../src/actions/plugins/reach.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([whoCan, approve, aiTools, noConfirm]);
