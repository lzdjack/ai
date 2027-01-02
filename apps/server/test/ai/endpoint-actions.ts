// 每个会改东西的接口对应哪个操作（docs/10 §3.3）：新加一个接口，没写进来自动检查就不过。写了几个操作的，按送来的内容分。
// 不该给 AI 做的写明为什么。`~` 是 /v1/workspaces/:ws。写得对不对，由 action-checks.ts 按每个按钮时核对。
type For = string | readonly string[] | { why: string };
const no = (why: string) => ({ why });

const SIGN_IN = no('登录和注册：要人自己来，密码和验证码不经过 AI');
const PROGRAM = no('程序自己用的，页面上没有这个按钮');
const TALK = no('对话本身：是人在和 AI 说话');
const ANSWER = no('回答 AI 问的、点「确认」：只能由人点');
const HANDS_ON = no('人自己接过 AI 的电脑来操作');
const KEYS = no('钥匙是给别的程序用的，内容只给人看一次，AI 不能给自己开');
const TRY_SECRET = no('保存以前先试一下刚填的密码或令牌，人还开着那张表单');
const PLUGIN_TOOL = no('插件的功能本身：AI 直接用这个功能，不另外登记操作');
const ADMIN = no('管理后台，AL3f 做');

export const ENDPOINTS: Record<string, For> = {
  // 登录、账号
  'POST /v1/auth/otp': SIGN_IN,
  'POST /v1/auth/register': SIGN_IN,
  'POST /v1/auth/login': SIGN_IN,
  'POST /v1/auth/password-reset': SIGN_IN,
  'POST /v1/auth/initial-password': SIGN_IN,
  'POST /v1/auth/reset-link': SIGN_IN,
  'POST /v1/auth/refresh': SIGN_IN,
  'POST /v1/auth/logout': SIGN_IN,
  'POST /v1/auth/cli/exchange': SIGN_IN,
  'POST /v1/auth/sso/start': SIGN_IN,
  'POST /v1/auth/sso/exchange': SIGN_IN,
  'POST /sso/:slug/acs': SIGN_IN,
  'POST /v1/auth/admin-handoff/preview': SIGN_IN,
  'POST /v1/auth/admin-handoff/exchange': SIGN_IN,
  'POST /v1/auth/admin-handoff/decline': SIGN_IN,
  'POST /v1/groups/:org/admin-handoff': SIGN_IN,
  'POST ~/admin-handoff': SIGN_IN,
  'POST /v1/ws-ticket': PROGRAM,
  'PUT /v1/me/devices/:id': PROGRAM,
  'PATCH /v1/me/preferences': 'me.preferences',
  'POST /v1/me/password': 'me.password',
  'POST /v1/me/domain-join': 'me.join_space',
  'DELETE /v1/me/domain-join': 'me.withdraw_join',
  'POST /v1/invitations/accept': 'me.accept_invitation',
  'POST /v1/workspaces': 'me.create_space',
  'PUT ~/me/accounts/:id': 'me.save_account',
  'DELETE ~/me/accounts/:id': 'me.remove_account',
  'POST ~/me/accounts/:id/verify': 'me.check_account',
  'POST ~/notifications/:id/read': 'me.read_notices',
  'POST ~/notifications/read-all': 'me.read_notices',
  'POST ~/notifications/test': 'me.test_notice',
  'PUT ~/notify-settings': 'me.notify_settings',
  'PUT ~/ai-guard/mine': 'me.ai_reach',
  'PUT ~/ai-guard/mine/code-host-write': 'me.ai_reach',
  'POST ~/access-keys': KEYS,
  'DELETE ~/access-keys/:id': KEYS,
  'POST ~/access-keys/cli-login': KEYS,
  'DELETE /v1/access-key': KEYS,

  // 执行器、插件、AI 的电脑自己来调的
  'POST /v1/runner/register': PROGRAM,
  'POST /v1/runner/evidence': PROGRAM,
  'POST /v1/runner/artifact': PROGRAM,
  'POST /v1/runner/artifact/fetch': PROGRAM,
  'POST /v1/runner/git/:repo/git-upload-pack': PROGRAM,
  'POST /v1/runner/git/:repo/git-receive-pack': PROGRAM,
  'POST /v1/computers/enroll': PROGRAM,
  'PUT /v1/host/tickets/:id/cards': PROGRAM,
  'PUT /v1/host/tickets/:id/badge': PROGRAM,
  'PUT /v1/host/tickets/:id/data/:key': PROGRAM,
  'POST /v1/host/needs/:key/run': PROGRAM,
  'POST /v1/host/tickets/:id/rework': PROGRAM,
  'POST /v1/host/tickets/:id/confirm': PROGRAM,
  'POST /v1/host/notify': PROGRAM,
  'PUT /v1/host/storage': PROGRAM,
  'POST /v1/host/rollbacks': PROGRAM,
  'POST /v1/host/rollbacks/reads': PROGRAM,
  'POST /v1/host/rollbacks/:id/cancel': PROGRAM,
  'POST /v1/host/rollbacks/:id/verification': PROGRAM,

  // 事项
  'POST ~/tickets/:id/review': ['item.approve', 'item.send_back'],
  'POST ~/tickets/:id/retry': 'item.retry',
  'POST ~/tickets/:id/reopen': 'item.reopen',
  'POST ~/tickets/:id/stop': 'item.stop',
  'POST ~/tickets/:id/restart': 'item.restart',
  'POST ~/tickets/:id/takeover': 'item.take_over',
  'POST ~/tickets/:id/takeover/cancel': 'item.give_back',
  'POST ~/tickets/:id/self-delivery': 'item.hand_in',
  'POST ~/tickets/:id/complete': 'item.complete',
  'POST ~/tickets/:id/platform-confirm': 'item.platform_done',
  'POST ~/tickets/:id/source-recall': 'item.recall_decide',
  'POST ~/tickets/:id/merge': 'item.merge',
  'POST ~/tickets/:id/not-same': 'item.not_same',
  'POST ~/tickets/:id/project': 'colleague.teach',
  'POST ~/tickets/:id/attachments': 'item.add_attachment',
  'POST ~/tickets/:id/send-to-pc': 'item.send_to_pc',
  'POST ~/tickets/:id/info-requests/:reqId/answer': 'item.answer',
  'POST ~/tickets/:id/info-requests/:reqId/confirm': 'item.send_question',
  'POST ~/tickets/:id/info-requests/:reqId/resend': 'item.resend_question',
  'POST ~/tickets/:id/info-requests/:reqId/skip': 'item.skip_question',
  'PUT ~/tickets/:id/rounds/:no/marks': 'item.mark_seen',
  'PUT ~/tickets/:id/rounds/:no/second-review/findings/:finding': 'item.mark_doubt',
  'POST ~/tickets/:id/rounds/:no/second-review/retry': 'item.recheck',
  'POST ~/tickets/:id/triage/retriage': 'item.retriage',
  'POST ~/tickets/:id/triage/:resultId/fields/:key/adopt': 'item.adopt',
  'POST ~/tickets/:id/triage/:resultId/fields/:key/change': ['item.change', 'item.move_project'],
  'POST ~/tickets/:id/triage/:resultId/fields/:key/undo': 'item.undo',

  // 提一个问题
  'POST ~/requests': 'request.new',
  'DELETE ~/requests/:id': 'request.drop',
  'POST ~/requests/:id/answer': 'request.answer',
  'POST ~/requests/:id/attach-repo': 'request.attach_repo',
  'POST ~/requests/:id/hand-over': 'request.hand_over',
  'POST ~/requests/:id/not-here': 'request.not_here',
  'POST ~/requests/:id/restart': 'request.restart',
  'POST ~/requests/:id/split': 'request.split',
  'POST ~/request-files': no('先传文件，跟着后面那句话一起用'),

  // 发布
  'POST ~/tickets/:id/delivery/test': 'release.to_test',
  'POST ~/tickets/:id/delivery/merge-review': ['release.approve_merge', 'release.reject_merge'],
  'POST ~/tickets/:id/delivery/retest': 'release.retest',
  'POST ~/tickets/:id/delivery/approval': 'release.approve',
  'POST ~/tickets/:id/delivery/main': 'release.merge_main',
  'POST ~/tickets/:id/delivery/production': 'release.to_production',
  'POST ~/tickets/:id/delivery/retry': 'release.retry',

  // AI 同事
  'POST ~/ai/commands': TALK,
  'POST ~/ai/sessions': 'colleague.new_topic',
  'POST ~/ai/projects/:id/session': no('打开这个项目里和 AI 说话的地方，没有就建一段，不改别的'),
  'POST ~/ai/sessions/:id/plan/agree': 'task.agree_plan',
  'POST ~/ai/approvals/:id/decision': ANSWER,
  'POST ~/confirmations/:id/decide': ANSWER,
  'POST ~/ai/offers/answer': ANSWER,
  'POST ~/card-press': no('卡上的按钮：做的就是那个按钮自己的操作'),
  'POST ~/ai/approvals/:id/send-to-pc': 'colleague.send_card',
  'POST ~/ai/memories': 'colleague.remember',
  'PATCH ~/ai/memories/:id': 'colleague.edit_memory',
  'DELETE ~/ai/memories/:id': 'colleague.forget',
  'POST ~/ai/memories/:id/confirm': 'colleague.confirm_memory',
  'POST ~/ai/constraints': 'colleague.add_rule',
  'PATCH ~/ai/constraints/:id': 'colleague.edit_rule',
  'DELETE ~/ai/constraints/:id': 'colleague.delete_rule',
  'POST ~/ai/feed/:id/read': 'colleague.read_feed',
  'POST ~/ai/feed/read-all': 'colleague.read_feed',
  'POST ~/ai/feed/:id/dismiss': no('暂时忽略一条检查结果：只在那张卡上点'),
  'DELETE ~/ai/waits/:id': 'colleague.cancel_wait',
  'PATCH ~/ai/routines/:id': 'colleague.edit_routine',
  'DELETE ~/ai/routines/:id': 'colleague.delete_routine',
  'POST ~/ai/routines/:id/seen': no('人打开看过了，页面自己记的'),
  'PATCH ~/ai/proactive': 'colleague.proactive',
  'POST ~/ai/proactive/run': 'colleague.check_now',
  'POST ~/ai/computers/device-code': 'colleague.connect_computer',
  'DELETE ~/ai/computers/:id': 'colleague.remove_computer',
  'POST ~/ai/computers/:id/takeover': HANDS_ON,
  'POST ~/ai/computers/:id/input': HANDS_ON,
  'POST ~/ai/computers/:id/handback': HANDS_ON,
  'POST ~/lessons': 'colleague.teach',
  'PATCH ~/lessons/:id': 'colleague.edit_lesson',
  'DELETE ~/lessons/:id': 'colleague.delete_lesson',
  'POST ~/lessons/:id/approve': 'colleague.approve_lesson',
  'POST ~/lessons/:id/reject': 'colleague.reject_lesson',
  'POST ~/lessons/from-memories': 'colleague.share_memories',
  'POST ~/action-runs/undo': 'colleague.undo_all',

  // 界面排版
  'PUT ~/layouts/:slot': 'layout.save',
  'DELETE ~/layouts/:slot': 'layout.default',
  'POST ~/layouts/:slot/revert': 'layout.revert',
  'POST ~/layouts/:slot/preview': no('只是先看看样子，什么都不改'),

  // 设置 → 项目
  'DELETE ~/projects/:id': 'settings.delete_project',
  'POST ~/onboarding/health-check': 'settings.recheck',
  'POST ~/projects/:id/trial-build': 'settings.trial_build',
  'POST ~/projects/:id/environments': ['settings.add_environment', 'settings.add_production'],
  'POST ~/projects/:id/environments/:env/accounts': 'settings.add_account',
  'POST ~/projects/:id/environments/:env/accounts/try': TRY_SECRET,
  'POST ~/projects/:id/env-accounts/check': 'settings.check_accounts',
  'PATCH ~/projects/:id/env-accounts/:account': [
    'settings.edit_account',
    'settings.account_password',
  ],
  'DELETE ~/projects/:id/env-accounts/:account': 'settings.delete_account',
  'PUT ~/projects/:id/evidence-retention': 'settings.keep_evidence',
  'PUT ~/projects/:id/log-settings': ['settings.logs', 'settings.open_logs'],
  'POST ~/projects/:id/log-sources': 'settings.add_log',
  'POST ~/projects/:id/log-sources/check': 'settings.check_log',
  'PATCH ~/projects/:id/log-sources/:sid': ['settings.edit_log', 'settings.move_log'],
  'DELETE ~/projects/:id/log-sources/:sid': 'settings.delete_log',
  'PUT ~/projects/:id/no-owner-policy': 'settings.no_owner',
  'PUT ~/projects/:id/release-config': 'settings.release',
  'PUT ~/projects/:id/skills/:sid': 'settings.toggle_skill',
  'PUT ~/projects/:id/workflow/draft': 'settings.edit_flow',
  'POST ~/projects/:id/workflow/preset': 'settings.flow_preset',
  'POST ~/projects/:id/workflow/publish': 'settings.publish_flow',
  'POST ~/projects/:id/workflow/versions/:vid/activate': 'settings.old_flow',
  'POST ~/repos/batch-attach': 'settings.add_repos',
  'PATCH ~/repos/:id': ['settings.repo_settings', 'settings.repo_access'],
  'DELETE ~/repos/:id': 'settings.remove_repo',
  'POST ~/repos/:id/probe': 'settings.read_repo',
  'PUT ~/repos/:id/code-source': 'settings.code_source',
  'POST ~/repos/:id/code-source/check': 'settings.check_code',

  // 设置 → 执行器
  'POST ~/runners': 'settings.add_runner',
  'POST ~/runners/this-computer': no('把手边这台电脑登记成执行器：要在那台电脑的程序里点'),
  'PATCH ~/runners/:id': 'settings.rename_runner',
  'PUT ~/runners/:id/computers': 'settings.runner_computers',
  'POST ~/runners/:id/drain': 'settings.drain_runner',
  'POST ~/runners/:id/revoke': 'settings.revoke_runner',
  'PUT ~/runners/connect': 'settings.runner_address',
  'POST ~/runners/connect/check': 'settings.check_runner_address',

  // 设置 → 连接器
  'POST ~/connectors': 'settings.connect',
  'POST ~/connectors/verify': TRY_SECRET,
  'PATCH ~/connectors/:id': 'settings.edit_connector',
  'DELETE ~/connectors/:id': 'settings.delete_connector',
  'POST ~/connectors/:id/verify': 'settings.test_connector',
  'PUT ~/connectors/:id/ai-access': 'settings.ai_code',
  'POST ~/connectors/:id/collect': 'settings.collect_now',
  'PUT ~/connectors/:id/ticket-fields': 'settings.ticket_fields',
  'PUT ~/connectors/:id/triggers': 'settings.collect_rule',
  'POST ~/connectors/:id/triggers/preview': 'settings.trial_collect',
  'DELETE ~/triggers/:id': 'settings.delete_trigger',

  // 设置 → 全局 AI
  'PATCH ~/ai-settings': 'settings.ai_settings',
  'PUT ~/ai-settings/gateway': ['settings.model_service', 'settings.server_model'],
  'PUT ~/ai-settings/backup': ['settings.ai_backup', 'settings.no_ai_backup'],
  'POST ~/ai-settings/try': 'settings.try_ai',
  'PUT ~/ai-settings/vision': 'settings.ai_vision',
  'PUT ~/ai-guard': 'settings.ai_guard',
  'DELETE ~/ai-guard/rules/:id': 'settings.revoke_ai_rule',
  'POST ~/ai-guard/blocked/:id/release': 'settings.release_ai_action',
  'PUT ~/ai-egress': 'settings.ai_sites',
  'POST ~/engine-routes': 'settings.add_ai_route',
  'PUT ~/engine-routes/:id': 'settings.edit_ai_route',
  'DELETE ~/engine-routes/:id': 'settings.delete_ai_route',
  'PATCH ~/team-agent': 'settings.team_agent',
  'PUT ~/actions/:id/ai': 'settings.ai_action',

  // 设置 → 成员、角色、账号对照，操作记录
  'POST ~/invitations': 'members.invite',
  'DELETE ~/invitations/:id': 'members.revoke_invitation',
  'POST ~/members/:user/deactivate': 'members.deactivate',
  'PUT ~/members/:user/org-units': 'members.departments',
  'POST ~/members/:user/reset-link': 'members.reset_link',
  'PUT ~/members/:user/roles': 'members.roles',
  'POST ~/org-units': 'members.add_unit',
  'PATCH ~/org-units/:id': ['members.edit_unit', 'members.unit_projects'],
  'DELETE ~/org-units/:id': 'members.delete_unit',
  'POST ~/roles': 'members.add_role',
  'PATCH ~/roles/:id': 'members.edit_role',
  'DELETE ~/roles/:id': 'members.delete_role',
  'POST ~/identities': 'members.bind_identity',
  'DELETE ~/identities/:id': 'members.unbind_identity',
  'POST ~/identity-issues/:id/resolve': 'members.unknown_person',
  'POST ~/operation-logs/:id/restore': 'oplog.restore',

  // 插件
  'POST ~/modules/:id/install': 'plugins.install',
  'POST ~/modules/:id/upgrade': 'plugins.upgrade',
  'DELETE ~/modules/:id': 'plugins.uninstall',
  'PUT ~/modules/:id/state': 'plugins.state',
  'PUT ~/modules/:id/install-policy': 'plugins.who_can',
  'PUT ~/modules/:id/runtime': 'plugins.runtime',
  'POST ~/modules/:id/permissions/approve': 'plugins.approve',
  'PUT ~/modules/:id/ai-tools': 'plugins.ai_tools',
  'PUT ~/modules/:id/no-confirm': 'plugins.no_confirm',
  'POST ~/modules/:id/self-install': 'plugins.use_myself',
  'DELETE ~/modules/:id/self-install': 'plugins.use_myself',
  'PUT ~/modules/:id/links/:need': 'plugins.link',
  'POST ~/modules/:id/links/suggest': no('只是让 AI 看看谁合适，选定要人点'),
  'PUT ~/modules/:id/settings': ['plugins.settings', 'plugins.fill_secret'],
  'POST ~/modules/:id/records': 'plugins.add_record',
  'POST ~/modules/:id/tools/:tool/call': PLUGIN_TOOL,
  'POST ~/modules/:id/views/:view/render': no('画出插件的页面，什么都不改'),
  'PUT ~/craft/:slot/mapping': 'plugins.slot',
  'POST ~/craft/:slot/run': PLUGIN_TOOL,
  'POST ~/own-plugins/yaml/check': 'plugins.check_file',
  'POST ~/own-plugins/yaml': 'plugins.save_file',
  'PUT ~/own-plugins/yaml/:id': 'plugins.save_file',
  'POST ~/own-plugins/mcp/probe': TRY_SECRET,
  'POST ~/own-plugins/mcp': 'plugins.connect_service',
  'PUT ~/own-plugins/mcp/:id': 'plugins.connect_service',
  'PUT ~/own-plugins/:id/visibility': 'plugins.visibility',
  'DELETE ~/own-plugins/:id': 'plugins.delete_own',
  'POST ~/plugin-markets': 'plugins.add_market',
  'POST ~/plugin-markets/:id/sync': 'plugins.sync_market',
  'DELETE ~/plugin-markets/:id': 'plugins.remove_market',

  // 技能
  'POST ~/skills': 'skills.create',
  'POST ~/skills/read-link': 'skills.read_link',
  'POST ~/skills/:sid/copy': 'skills.copy',
  'PUT ~/skills/:sid/draft': 'skills.edit_draft',
  'POST ~/skills/:sid/rollout': 'skills.publish',
  'PUT ~/skill-stages/:stage': 'skills.set_stage',
  'PUT ~/skill-stages/:stage/body': 'skills.stage_body',

  // 管理后台
  'POST /admin/api/logout': SIGN_IN,
  'POST /admin/api/ws-ticket': PROGRAM,
  'POST /admin/api/policies': ADMIN,
  'PUT /admin/api/policies/:id': ADMIN,
  'DELETE /admin/api/policies/:id': ADMIN,
  'PUT /admin/api/configs/:key': ADMIN,
  'POST /admin/api/domains': ADMIN,
  'PATCH /admin/api/domains/:id': ADMIN,
  'DELETE /admin/api/domains/:id': ADMIN,
  'POST /admin/api/domains/:id/verify': ADMIN,
  'POST /admin/api/domains/:id/joins/approve-all': ADMIN,
  'POST /admin/api/domain-joins/:id/approve': ADMIN,
  'POST /admin/api/domain-joins/:id/reject': ADMIN,
  'POST /admin/api/audit/export': ADMIN,
  'PATCH /admin/api/group': ADMIN,
  'POST /admin/api/group/invites': ADMIN,
  'POST /admin/api/group/invites/:id/resend': ADMIN,
  'DELETE /admin/api/group/invites/:id': ADMIN,
  'POST /admin/api/group/admins': ADMIN,
  'DELETE /admin/api/group/admins/:id': ADMIN,
  'POST /admin/api/group-membership': ADMIN,
  'POST /admin/api/group-membership/invites/:id/accept': ADMIN,
  'POST /admin/api/group-membership/invites/:id/reject': ADMIN,
  'POST /admin/api/group-membership/leave': ADMIN,
  'POST /admin/api/sso': ADMIN,
  'PATCH /admin/api/sso/:id': ADMIN,
  'DELETE /admin/api/sso/:id': ADMIN,
  'POST /admin/api/sso/:id/test': ADMIN,
  'POST /admin/api/encryption/enable': ADMIN,
  'POST /admin/api/encryption/disable': ADMIN,
  'POST /admin/api/encryption/rotate': ADMIN,
  'POST /admin/api/encryption/holders': ADMIN,
  'DELETE /admin/api/encryption/holders/:user_id': ADMIN,
  'POST /admin/api/encryption/holders/:user_id/remind': ADMIN,
  'POST /admin/api/encryption/holders/:user_id/confirm': ADMIN,
  'PUT /admin/api/encryption/me': ADMIN,
  'POST /admin/api/encryption/me/device': ADMIN,
  'POST /admin/api/encryption/runners/:runner_id/grant': ADMIN,
  'POST /admin/api/encryption/runners/:runner_id/reject': ADMIN,
};

/** 这个接口做的是哪几个操作；不给 AI 的是空的，没写的是 undefined */
export function actionsOf(endpoint: string): readonly string[] | undefined {
  const x = ENDPOINTS[endpoint.replace('/v1/workspaces/:ws/', '~/')];
  if (x === undefined) return undefined;
  return typeof x === 'string' ? [x] : 'why' in x ? [] : x;
}

const parts = (path: string) => path.split('?')[0]!.split('/');
const params = (endpoint: string) => endpoint.split('/:').length;

/** 页面送的地址是哪个接口：`/tickets/3f…/stop` → `POST ~/tickets/:id/stop`；空间里的不带 /v1/workspaces/… */
export function endpointOf(method: string, url: string): string | undefined {
  const at = parts(url.startsWith('/v1/') ? url : `~${url}`);
  return Object.keys(ENDPOINTS)
    .filter((x) => {
      const [m, path] = x.split(' ');
      const want = parts(path!);
      return (
        m === method &&
        want.length === at.length &&
        want.every((p, i) => p.startsWith(':') || p === at[i])
      );
    })
    .sort((a, b) => params(a) - params(b))[0];
}
