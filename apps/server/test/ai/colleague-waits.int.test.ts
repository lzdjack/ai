// 登记等待、取消等待：过一遍共用的检查。等到、到期、不做了怎么样，看 wait.int.test.ts。
import { dropWait, wait } from '../../src/actions/colleague/waits.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([wait, dropWait]);
