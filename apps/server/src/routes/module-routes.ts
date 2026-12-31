// /v1 routes of plugins in a workspace (docs/06 §12.2, §12.3).
import {
  LinkOptions,
  LinkSuggestions,
  ModuleWaits,
  PluginLinks,
  SetPluginLinkRequest,
  AddModuleRecordRequest,
  CallCapabilityRequest,
  CapabilityList,
  CapabilityQuery,
  CraftSlotSchema,
  DecideConfirmRequest,
  PluginSettingsQuery,
  PluginAppQuery,
  RenderViewRequest,
  SavePluginSettingsRequest,
  RunCraftRequest,
  SetCraftMappingRequest,
  type CraftPluginSlot,
  type InstallPolicy,
  ApproveModulePermissionsRequest,
  InstallModuleRequest,
  ModuleRecordQuery,
  ModuleRevQuery,
  UpgradeModuleRequest,
  SetAiToolsRequest,
  SetNoConfirmRequest,
  SetInstallPolicyRequest,
  SetModuleRuntimeRequest,
  SetModuleStateRequest,
  DecidedConfirm,
  McpToolResult,
  ModuleExecutorList,
  ModuleList,
  ModuleListQuery,
  RecommendedModuleList,
  ModuleRow,
  PluginAppResource,
  PluginSettingsView,
  PluginViewList,
  RenderViewResult,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { install, state, uninstall, upgrade } from '../actions/plugins/lifecycle.ts';
import {
  aiTools,
  approve,
  keepRecord,
  link,
  noConfirm,
  runtime,
  slot,
  useMyself,
  whoCan,
} from '../actions/plugins/reach.ts';
import { fillSecret, settings as pluginSettings } from '../actions/plugins/settings.ts';
import { runAction, runOneOf } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import { listOptions } from '../service/plugin-links.ts';
import { suggestLinks } from '../ai/plugin-suggest.ts';
import * as mod from '../service/module-service.ts';
import * as cap from '../service/plugin-call-service.ts';
import * as cfg from '../service/plugin-settings-service.ts';
import * as view from '../service/plugin-view-service.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { asSent } from './as-sent.ts';
import { actionKey, pressed } from './action-routes.ts';
import { sendPluginApp } from './plugin-app-answer.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Module = Type.Object({ ws: uuid, id: Type.String({ minLength: 1, maxLength: 64 }) });
const Need = Type.Object({
  ...Module.properties,
  need: Type.String({ minLength: 1, maxLength: 40 }),
});
const need = (req: FastifyRequest) => (req.params as { need: string }).need;
type P = Static<typeof Module>;
/** 页面给的是编号，操作里角色、部门可以写名字也可以写编号 */
const policyArgs = (x: InstallPolicy | undefined) =>
  x && { mode: x.mode, roles: x.role_ids, departments: x.department_ids };

const Tool = Type.Object({
  ws: uuid,
  id: Type.String({ minLength: 1, maxLength: 64 }),
  tool: Type.String({ minLength: 1, maxLength: 64 }),
});
const Slot = Type.Object({ ws: uuid, slot: CraftSlotSchema });
const View = Type.Object({
  ws: uuid,
  id: Type.String({ minLength: 1, maxLength: 64 }),
  view: Type.String({ minLength: 1, maxLength: 64 }),
});
const Confirm = Type.Object({ ws: uuid, id: uuid });

export function moduleRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: SourceSettings,
  plugins?: PluginSettings,
  apps: view.AppSandboxSettings = view.APP_SANDBOX_DEFAULT,
  proxy?: ModelProxy,
) {
  const { db } = host;
  const who = (req: FastifyRequest) => ({ userId: user(req), ws: p(req).ws });
  /** 做一个操作，返回做完以后的插件；市场和本空间都没有它了的返回 null */
  const doOn = async (req: FastifyRequest, action: Action, args: object) => {
    const id = p(req).id;
    await runAction(host, who(req), action, { plugin: id, ...args }, pressed(req));
    return mod.moduleAfter(db, s, user(req), p(req).ws, id);
  };
  const doneOn = async (req: FastifyRequest, action: Action, args: object) => {
    const m = await doOn(req, action, args);
    if (!m) throw new ApiFailure(404, 'module.not_found');
    return m;
  };
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  const rev = (req: FastifyRequest) => (req.query as ModuleRevQuery).rev;

  app.get(
    '/v1/workspaces/:ws/modules',
    { schema: { params: Workspace, querystring: ModuleListQuery, response: { 200: ModuleList } } },
    async (req) =>
      mod.listModules(
        db,
        s,
        user(req),
        p(req).ws,
        req.query as ModuleListQuery,
        localeOf(req.headers['accept-language']),
      ),
  );
  app.get(
    '/v1/workspaces/:ws/modules/:id',
    { schema: { params: Module, response: { 200: ModuleRow } } },
    async (req) => mod.getModule(db, s, user(req), p(req).ws, p(req).id),
  );
  // the executors a plugin's service may be run on (06 §12.6 第 4 条, M3t)
  app.get(
    '/v1/workspaces/:ws/module-executors',
    { schema: { params: Workspace, response: { 200: ModuleExecutorList } } },
    async (req) => mod.listModuleExecutors(db, user(req), p(req).ws),
  );
  // the first-run wizard's suggestions (06 §12.6 第 3 条)
  app.get(
    '/v1/workspaces/:ws/module-recommendations',
    { schema: { params: Workspace, response: { 200: RecommendedModuleList } } },
    async (req) => mod.recommendModules(db, s, user(req), p(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/install',
    // no body: installed with no Host API scope approved
    {
      schema: {
        params: Module,
        body: Type.Union([InstallModuleRequest, Type.Null()]),
        response: { 201: ModuleRow },
      },
    },
    async (req, reply) => {
      const { settings, runner_id, policy, ...body } =
        (req.body as InstallModuleRequest | null) ?? {};
      const args = {
        ...body,
        ...policyArgs(policy),
        runner: runner_id,
        host_scopes: body.host_scopes ?? [],
        secrets: body.secrets ?? [],
        filled_settings: settings ?? {},
      };
      return reply.code(201).send(await doneOn(req, install, args));
    },
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/state',
    { schema: { params: Module, body: SetModuleStateRequest, response: { 200: ModuleRow } } },
    async (req) => doneOn(req, state, req.body as SetModuleStateRequest),
  );
  // what stops when it is turned off (docs/10 §13.6)
  app.get(
    '/v1/workspaces/:ws/modules/:id/waits',
    { schema: { params: Module, response: { 200: ModuleWaits } } },
    async (req) => mod.moduleWaits(db, user(req), p(req).ws, p(req).id),
  );
  // 和谁配合 (docs/10 §7.4): what it needs and who does it, what could, what the AI would choose
  app.get(
    '/v1/workspaces/:ws/modules/:id/links',
    { schema: { params: Module, response: { 200: PluginLinks } } },
    async (req) => mod.moduleLinks(db, s, user(req), p(req).ws, p(req).id),
  );
  app.get(
    '/v1/workspaces/:ws/modules/:id/links/:need/options',
    { schema: { params: Need, response: { 200: LinkOptions } } },
    async (req) => listOptions(db, user(req), p(req).ws, p(req).id, need(req)),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/links/suggest',
    { schema: { params: Module, response: { 200: LinkSuggestions } } },
    async (req) => suggestLinks(db, proxy, user(req), p(req).ws, p(req).id),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/links/:need',
    {
      schema: { params: Need, body: SetPluginLinkRequest, response: { 200: PluginLinks } },
      ...asSent,
    },
    async (req) => {
      const { project_id, to } = req.body as SetPluginLinkRequest;
      const args = {
        plugin: p(req).id,
        need: need(req),
        project: project_id ?? undefined,
        chosen: to,
      };
      await runAction(host, who(req), link, args, pressed(req));
      return mod.moduleLinks(db, s, user(req), p(req).ws, p(req).id);
    },
  );
  // 谁能用上 (06 §12.6 第 3 条)
  app.put(
    '/v1/workspaces/:ws/modules/:id/install-policy',
    { schema: { params: Module, body: SetInstallPolicyRequest, response: { 200: ModuleRow } } },
    async (req) => {
      const { policy, rev } = req.body as SetInstallPolicyRequest;
      return doneOn(req, whoCan, { ...policyArgs(policy), rev });
    },
  );
  // 由谁运行, 调用配额 (06 §12.6 第 4、5 条)
  app.put(
    '/v1/workspaces/:ws/modules/:id/runtime',
    { schema: { params: Module, body: SetModuleRuntimeRequest, response: { 200: ModuleRow } } },
    async (req) => {
      const { runner_id, ...body } = req.body as SetModuleRuntimeRequest;
      return doneOn(req, runtime, { ...body, runner: runner_id });
    },
  );
  // 可安装: a member installs it for themselves, or takes it off
  app.post(
    '/v1/workspaces/:ws/modules/:id/self-install',
    { schema: { params: Module, response: { 200: ModuleRow } } },
    async (req) => doneOn(req, useMyself, { on: true }),
  );
  app.delete(
    '/v1/workspaces/:ws/modules/:id/self-install',
    { schema: { params: Module, response: { 200: ModuleRow } } },
    async (req) => doneOn(req, useMyself, { on: false }),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/upgrade',
    {
      schema: { params: Module, body: UpgradeModuleRequest },
    },
    async (req) => {
      const body = req.body as UpgradeModuleRequest;
      return doneOn(req, upgrade, { ...body, approve: body.approve ?? false });
    },
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/permissions/approve',
    { schema: { params: Module, body: ApproveModulePermissionsRequest } },
    // 按钮要点名；一样都没点的不当成「等着的全部」
    async (req) => {
      const body = req.body as ApproveModulePermissionsRequest;
      if (!body.keys && !body.host_scopes) throw new ApiFailure(400, 'module.nothing_to_approve');
      return doneOn(req, approve, body);
    },
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/ai-tools',
    { schema: { params: Module, body: SetAiToolsRequest } },
    async (req) => doneOn(req, aiTools, req.body as SetAiToolsRequest),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/no-confirm',
    { schema: { params: Module, body: SetNoConfirmRequest } },
    async (req) => doneOn(req, noConfirm, req.body as SetNoConfirmRequest),
  );
  app.delete(
    '/v1/workspaces/:ws/modules/:id',
    { schema: { params: Module, querystring: ModuleRevQuery } },
    async (req, reply) => {
      const m = await doOn(req, uninstall, { rev: rev(req) });
      // 市场上也没有了：没有可以显示的了
      return m ?? reply.code(204).send();
    },
  );

  app.get(
    '/v1/workspaces/:ws/modules/:id/records',
    { schema: { params: Module, querystring: ModuleRecordQuery } },
    async (req) =>
      mod.listRecords(db, s, user(req), p(req).ws, p(req).id, req.query as ModuleRecordQuery),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/records',
    { schema: { params: Module, body: AddModuleRecordRequest } },
    async (req, reply) => {
      const { ticket_id, ...body } = req.body as AddModuleRecordRequest;
      const args = { plugin: p(req).id, item: ticket_id, ...body };
      const { result } = await runAction(host, who(req), keepRecord, args, pressed(req));
      return reply.code(201).send({ ...(result.record as object), data: body.data });
    },
  );

  // the capability registry (06 §12.1 ②): what enabled plugins can do, as MCP tools
  app.get(
    '/v1/workspaces/:ws/capabilities',
    {
      schema: {
        params: Workspace,
        querystring: CapabilityQuery,
        response: { 200: CapabilityList },
      },
    },
    async (req) => cap.listCapabilities(db, s, user(req), p(req).ws, req.query as CapabilityQuery),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/tools/:tool/call',
    { schema: { params: Tool, body: CallCapabilityRequest, response: { 200: McpToolResult } } },
    async (req) => {
      const t = req.params as Static<typeof Tool>;
      return cap.callCapability(
        db,
        s,
        plugins,
        user(req),
        t.ws,
        t.id,
        t.tool,
        req.body as CallCapabilityRequest,
        actionKey(req),
      );
    },
  );
  // craft slots a plugin fills (06 §7.1), at three levels
  app.get('/v1/workspaces/:ws/craft/mappings', { schema: { params: Workspace } }, async (req) =>
    cap.listCraftMappings(db, user(req), p(req).ws),
  );
  app.put(
    '/v1/workspaces/:ws/craft/:slot/mapping',
    { schema: { params: Slot, body: SetCraftMappingRequest } },
    async (req) => {
      const x = req.params as { ws: string; slot: CraftPluginSlot };
      const { project_id, repo_id, env_id, capability } = req.body as SetCraftMappingRequest;
      const args = {
        slot: x.slot,
        project: project_id,
        repo: repo_id,
        environment: env_id,
        capability,
      };
      const { result } = await runAction(host, who(req), slot, args, pressed(req));
      return { mapping: result.mapping };
    },
  );
  app.post(
    '/v1/workspaces/:ws/craft/:slot/run',
    { schema: { params: Slot, body: RunCraftRequest } },
    async (req) => {
      const x = req.params as { ws: string; slot: CraftPluginSlot };
      return cap.runCraft(db, s, plugins, user(req), x.ws, x.slot, req.body as RunCraftRequest);
    },
  );

  // what plugins show (06 §12.2 views): the slots, one view drawn now, 「插件设置」, bell cards
  app.get(
    '/v1/workspaces/:ws/views',
    { schema: { params: Workspace, response: { 200: PluginViewList } } },
    async (req) => view.listViews(db, s, apps, user(req), p(req).ws),
  );
  // a page's or tab's own interface (MCP Apps, 06 §12.2 「两种渲染」)
  app.get(
    '/v1/workspaces/:ws/modules/:id/views/:view/app',
    { schema: { params: View, querystring: PluginAppQuery, response: { 200: PluginAppResource } } },
    async (req, reply) => {
      const x = req.params as Static<typeof View>;
      const app = await view.pluginApp(
        db,
        s,
        plugins,
        apps,
        user(req),
        x.ws,
        x.id,
        x.view,
        req.query as PluginAppQuery,
      );
      return sendPluginApp(req, reply, app);
    },
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/views/:view/render',
    { schema: { params: View, body: RenderViewRequest, response: { 200: RenderViewResult } } },
    async (req) => {
      const x = req.params as Static<typeof View>;
      return view.renderView(
        db,
        s,
        plugins,
        user(req),
        x.ws,
        x.id,
        x.view,
        req.body as RenderViewRequest,
      );
    },
  );
  app.get(
    '/v1/workspaces/:ws/modules/:id/settings',
    {
      schema: {
        params: Module,
        querystring: PluginSettingsQuery,
        response: { 200: PluginSettingsView },
      },
    },
    async (req) =>
      cfg.getPluginSettings(db, user(req), p(req).ws, p(req).id, req.query as PluginSettingsQuery),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/settings',
    {
      schema: {
        params: Module,
        body: SavePluginSettingsRequest,
        response: { 200: PluginSettingsView },
      },
    },
    async (req) => {
      const { ws, id } = p(req);
      const { project_id, scope, values } = req.body as SavePluginSettingsRequest;
      const read = () => cfg.getPluginSettings(db, user(req), ws, id, { project_id });
      // 填密钥、清密钥要人自己来，是另一个操作
      const pick = async () => {
        const secret = (await read()).fields.filter(
          (f) => f.secret && (values[f.key] ?? null) !== '',
        );
        return secret.some((f) => f.key in values) ? fillSecret : pluginSettings;
      };
      const args = { plugin: id, scope, project: project_id, values };
      await runOneOf(host, who(req), pick, args, pressed(req));
      return read();
    },
  );
  app.post(
    '/v1/workspaces/:ws/confirmations/:id/decide',
    { schema: { params: Confirm, body: DecideConfirmRequest, response: { 200: DecidedConfirm } } },
    async (req) => {
      const x = req.params as Static<typeof Confirm>;
      const b = req.body as DecideConfirmRequest;
      return view.decideConfirm(db, s, plugins, user(req), x.ws, x.id, b.approve);
    },
  );
}
