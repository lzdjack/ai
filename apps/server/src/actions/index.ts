// 总清单（docs/10 §3.2）：每个操作在这里列一行。谁能用谁：routes、ai → actions → service，service 不能反过来用这里
// 的（`cc/boundaries` 管着）。
import { checkActions } from './define.ts';
import { sendBack } from './item/send-back.ts';
import { toTest } from './release/to-test.ts';

export const ACTIONS = checkActions([sendBack, toTest]);
