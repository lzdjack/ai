// 总清单（docs/10 §3.2）：每个操作在这里列一行。谁能用谁：routes、ai → actions → service，service 不能反过来用这里
// 的（`cc/boundaries` 管着）。
import { checkActions } from './define.ts';
import { sendBack } from './item/send-back.ts';
import { toTest } from './release/to-test.ts';
import {
  aiCode,
  collectNowAction,
  connectPlatform,
  deleteConnectorAction,
  deleteTriggerAction,
  editConnector,
  testConnector,
} from './settings/connectors.ts';
import { saveRule, ticketFields, trialCollect } from './settings/intake.ts';
import {
  addAiRoute,
  changeAiGuard,
  changeAiSettings,
  deleteAiRoute,
  editAiRoute,
  modelService,
  revokeAiRule,
  serverModel,
} from './settings/ai.ts';
import { aiSites, aiVision, releaseAiAction, tryAi } from './settings/ai-reach.ts';
import { releaseSetup } from './settings/release.ts';
import { accountPassword, addAccount, editAccount } from './settings/accounts.ts';
import { checkAccounts, recheck, tryBuild } from './settings/checks.ts';
import { addEnvironment, addProduction, deleteAccount } from './settings/environments.ts';
import {
  addLog,
  checkLog,
  deleteLog,
  editLog,
  logSettings,
  moveLog,
  openLogs,
} from './settings/logs.ts';
import {
  keepEvidence,
  noOwner,
  removeProject,
  removeRepo,
  toggleSkill,
} from './settings/project.ts';
import {
  addRunner,
  checkRunnerAddress,
  drainRunner,
  renameRunnerAction,
  revokeRunnerAction,
  runnerAddress,
  runnerComputers,
} from './settings/runners.ts';
import {
  addRepos,
  checkCode,
  codeSource,
  readRepoSetup,
  repoAccess,
  repoSettings,
} from './settings/repos.ts';
import { changeTeamAgent } from './settings/team-agent.ts';
import { activateFlow, editFlow, publishFlow, usePreset } from './settings/workflow.ts';

export const ACTIONS = checkActions([
  sendBack,
  toTest,
  // 设置 · 项目
  recheck,
  checkAccounts,
  tryBuild,
  addEnvironment,
  addProduction,
  addAccount,
  accountPassword,
  editAccount,
  deleteAccount,
  logSettings,
  openLogs,
  checkLog,
  addLog,
  editLog,
  moveLog,
  deleteLog,
  noOwner,
  toggleSkill,
  keepEvidence,
  addRepos,
  checkCode,
  readRepoSetup,
  repoSettings,
  repoAccess,
  codeSource,
  releaseSetup,
  removeRepo,
  removeProject,
  editFlow,
  usePreset,
  publishFlow,
  activateFlow,
  // 设置 · 执行器
  addRunner,
  renameRunnerAction,
  drainRunner,
  runnerComputers,
  revokeRunnerAction,
  runnerAddress,
  checkRunnerAddress,
  // 设置 · 来源采集、连接器
  collectNowAction,
  trialCollect,
  saveRule,
  ticketFields,
  deleteTriggerAction,
  connectPlatform,
  testConnector,
  editConnector,
  aiCode,
  deleteConnectorAction,
  // 设置 · 全局 AI
  modelService,
  serverModel,
  changeAiSettings,
  changeAiGuard,
  revokeAiRule,
  addAiRoute,
  editAiRoute,
  deleteAiRoute,
  changeTeamAgent,
  aiSites,
  releaseAiAction,
  aiVision,
  tryAi,
]);
