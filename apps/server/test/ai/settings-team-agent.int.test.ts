// 团队同事的设置：过一遍共用的检查。
import { changeTeamAgent } from '../../src/actions/settings/team-agent.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([changeTeamAgent]);
