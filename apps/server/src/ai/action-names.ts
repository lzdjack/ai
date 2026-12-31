// 几个别处也要认的工具名：找操作、做操作；还有几个操作的编号。
export const FIND_ACTION = 'find_action';
export const DO_ACTION = 'do_action';
/** 读写本人的记忆和要求的操作：别的 AI 拿着他的钥匙来，没打开「让它用我的记忆」就没有 */
export const MEMORY_ACTIONS = [
  'colleague.remember',
  'colleague.edit_memory',
  'colleague.confirm_memory',
  'colleague.forget',
  'colleague.add_rule',
  'colleague.edit_rule',
  'colleague.delete_rule',
];
