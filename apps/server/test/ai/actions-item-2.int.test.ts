// 事项的操作，分三份同时跑：第 2 份。每个操作要过哪些检查见 action-checks.ts
import { ACTIONS } from '../../src/actions/index.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions(ACTIONS.filter((a) => a.id.startsWith('item.')).filter((_, i) => i % 3 === 1));
