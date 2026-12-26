// /v1 routes of plugins in a workspace (docs/06 §12.2, §12.3).
import {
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
  ApproveModulePermissionsRequest,
  InstallModuleRequest,
  ModuleRecordQuery,
  ModuleRevQuery,
  UpgradeModuleQuery,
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
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import * as mod from '../service/module-service.ts';
import * as cap from '../service/plugin-call-service.ts';
import * as cfg from '../service/plugin-settings-service.ts';
import * as view from '../service/plugin-view-service.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { sendPluginApp } from './plugin-app-answer.ts';

const uuid = Type.String({ format: 'uuid' });
const Workspace = Type.Object({ ws: uuid });
const Module = Type.Object({ ws: uuid, id: Type.String({ minLength: 1, maxLength: 64 }) });
type P = Static<typeof Module>;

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
  db: Db,
  a: AccountSettings,
  s: SourceSettings,
  plugins?: PluginSettings,
  apps: view.AppSandboxSettings = view.APP_SANDBOX_DEFAULT,
) {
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
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await mod.installModule(
            db,
            s,
            user(req),
            p(req).ws,
            p(req).id,
            (req.body as InstallModuleRequest | null) ?? {},
          ),
        ),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/state',
    { schema: { params: Module, body: SetModuleStateRequest, response: { 200: ModuleRow } } },
    async (req) =>
      mod.setModuleState(db, s, user(req), p(req).ws, p(req).id, req.body as SetModuleStateRequest),
  );
  // 谁能用上 (06 §12.6 第 3 条)
  app.put(
    '/v1/workspaces/:ws/modules/:id/install-policy',
    { schema: { params: Module, body: SetInstallPolicyRequest, response: { 200: ModuleRow } } },
    async (req) =>
      mod.setInstallPolicy(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as SetInstallPolicyRequest,
      ),
  );
  // 由谁运行, 调用配额 (06 §12.6 第 4、5 条)
  app.put(
    '/v1/workspaces/:ws/modules/:id/runtime',
    { schema: { params: Module, body: SetModuleRuntimeRequest, response: { 200: ModuleRow } } },
    async (req) =>
      mod.setModuleRuntime(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as SetModuleRuntimeRequest,
      ),
  );
  // 可安装: a member installs it for themselves, or takes it off
  app.post(
    '/v1/workspaces/:ws/modules/:id/self-install',
    { schema: { params: Module, response: { 200: ModuleRow } } },
    async (req) => mod.installForMe(db, s, user(req), p(req).ws, p(req).id, true),
  );
  app.delete(
    '/v1/workspaces/:ws/modules/:id/self-install',
    { schema: { params: Module, response: { 200: ModuleRow } } },
    async (req) => mod.installForMe(db, s, user(req), p(req).ws, p(req).id, false),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/upgrade',
    {
      schema: { params: Module, querystring: UpgradeModuleQuery },
    },
    async (req) =>
      mod.upgradeModule(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        rev(req),
        (req.query as UpgradeModuleQuery).approve ?? false,
      ),
  );
  app.post(
    '/v1/workspaces/:ws/modules/:id/permissions/approve',
    { schema: { params: Module, body: ApproveModulePermissionsRequest } },
    async (req) =>
      mod.approvePermissions(
        db,
        s,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as ApproveModulePermissionsRequest,
      ),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/ai-tools',
    { schema: { params: Module, body: SetAiToolsRequest } },
    async (req) =>
      mod.setAiTools(db, s, user(req), p(req).ws, p(req).id, req.body as SetAiToolsRequest),
  );
  app.put(
    '/v1/workspaces/:ws/modules/:id/no-confirm',
    { schema: { params: Module, body: SetNoConfirmRequest } },
    async (req) =>
      mod.setNoConfirm(db, s, user(req), p(req).ws, p(req).id, req.body as SetNoConfirmRequest),
  );
  app.delete(
    '/v1/workspaces/:ws/modules/:id',
    { schema: { params: Module, querystring: ModuleRevQuery } },
    async (req) => mod.uninstallModule(db, s, user(req), p(req).ws, p(req).id, rev(req)),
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
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await mod.addRecord(
            db,
            s,
            user(req),
            p(req).ws,
            p(req).id,
            req.body as AddModuleRecordRequest,
          ),
        ),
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
      return {
        mapping: await cap.setCraftMapping(
          db,
          s,
          user(req),
          x.ws,
          x.slot,
          req.body as SetCraftMappingRequest,
        ),
      };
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
    async (req) =>
      cfg.savePluginSettings(
        db,
        s.masterKey,
        user(req),
        p(req).ws,
        p(req).id,
        req.body as SavePluginSettingsRequest,
      ),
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
