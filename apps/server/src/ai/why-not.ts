// 没做成是哪一种（docs/10 §13.3）：过一会儿会好的自动再试，别的说清楚缺什么、找谁、先做什么。按报错的状态码分；同一个
// 状态码下不是这一种的，在这里点名。
import { NotFoundError, RevConflictError } from '../db/write.ts';
import { ApiFailure, pgCode } from '../service/errors.ts';

/** later 过一会儿会好；person 要人处理；input 内容不对；first 现在不能做；seen 别人刚改过；unsure 不知道做成没有，不能再做 */
export type WhyNot = 'later' | 'person' | 'input' | 'first' | 'seen' | 'unsure';

/** 密码、密钥、令牌不对，没有权限，用满了：再试多少次都一样，要人去处理 */
const PERSON = new Set([
  'access_key.day_full',
  'account.credential_required',
  'account.not_set',
  'account.verify_failed',
  'ai.key_required',
  'ai.no_server_model',
  'ai.read_only',
  'auth.locked',
  'code_slot.no_git_access',
  'connector.verify_failed',
  'repo.no_connector',
  'ticket.other_letter',
]);
/** 别人在这之后改过同一处，这次没有动 */
const SEEN = new Set(['action.just_changed', 'action.card_changed', 'common.rev_conflict']);
/** 交给对方了，没有回话：是 502，但可能已经做了 */
const UNSURE_CODE = 'capability.unsure';
/** 等一会儿也不会好的 429、502 */
const FIRST = new Set(['ai.proactive.cooldown']);
const INPUT = new Set(['code_slot.bad_result', 'skill.link_unreachable']);

/** 连接断了：库没起来、正在重启、对方掐断 */
const CUT = /^(08...|57P0[123]|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT)$/;

/** 认不出的是空：那是程序自己的错，照原样报 */
export function whyNot(e: unknown): WhyNot | null {
  if (e instanceof RevConflictError) return 'seen';
  if (e instanceof NotFoundError) return 'input';
  if (!(e instanceof ApiFailure)) return CUT.test(pgCode(e) ?? '') ? 'later' : null;
  if (e.code === UNSURE_CODE) return 'unsure';
  if (SEEN.has(e.code)) return 'seen';
  if (PERSON.has(e.code)) return 'person';
  if (FIRST.has(e.code)) return 'first';
  if (INPUT.has(e.code)) return 'input';
  if (e.status === 429 || e.status >= 500) return 'later';
  if (e.status === 401 || e.status === 402 || e.status === 403) return 'person';
  return e.status === 409 ? 'first' : 'input';
}

/** 告诉 AI 接下来怎么办；写在「Not done: 原因.」后面。不确定的不能这样说，另有一句（plugin-chat.ts 的 `UNSURE`） */
export const NEXT: Record<Exclude<WhyNot, 'unsure'>, string> = {
  later:
    'It was tried several times and the other side still did not answer. Do not try again now: tell the person what did not answer and that it can be done again later.',
  person:
    'Trying again changes nothing. Tell the person what is missing (a permission, a password or key, more allowance) and who can fix it.',
  input:
    'Something given was wrong. Correct it once if what was said or what you can look up makes the right value clear; otherwise ask the person.',
  first:
    'It cannot be done as things stand now. Do not try again: tell the person what has to happen first.',
  seen: 'Nothing was changed: someone else changed the same thing after the person asked. Tell the person what it is now and who changed it, and ask whether they still want their change. Do it only after they answer.',
};

export interface RetrySettings {
  /** 过一会儿会好的最多再试几次 */
  times: number;
  /** 第一次等多久，之后每次加倍 */
  waitMs: number;
}
export const RETRY: RetrySettings = { times: 3, waitMs: 1000 };

/** 过一会儿会好的再试；`signal` 停了就不等了。只能做一次的不要用它 */
export async function retrying<T>(
  fn: () => Promise<T>,
  { times, waitMs }: RetrySettings,
  signal: AbortSignal,
): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await fn();
    } catch (e) {
      if (n >= times || signal.aborted || whyNot(e) !== 'later') throw e;
      await new Promise<void>((done) => {
        const over = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', over);
          done();
        };
        const timer = setTimeout(over, waitMs * 2 ** n);
        signal.addEventListener('abort', over);
      });
      if (signal.aborted) throw e;
    }
  }
}
