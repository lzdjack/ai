// 装插件、升级、停用、卸载，改由谁运行：各过一遍共用的检查。
import { install, state, uninstall, upgrade } from '../../src/actions/plugins/lifecycle.ts';
import { runtime } from '../../src/actions/plugins/reach.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([install, upgrade, uninstall, state, runtime]);
