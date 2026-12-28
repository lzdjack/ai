// 停用执行器、改连接地址：和 settings-runners 分两份同时跑。
import { revokeRunnerAction, runnerAddress } from '../../src/actions/settings/runners.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([revokeRunnerAction, runnerAddress]);
