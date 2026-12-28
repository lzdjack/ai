// 总清单（docs/10 §3.2）：每个操作在这里列一行。谁能用谁：routes、ai → actions → service，service 不能反过来用这里
// 的（`cc/boundaries` 管着）。
import { checkActions } from './define.ts';
import { answer, resendQuestion, sendQuestion, skipQuestion } from './item/ask.ts';
import { addAttachment } from './item/attachment.ts';
import { complete, platformDone, recallDecide } from './item/close.ts';
import { approve, markDoubt, markSeen, recheck } from './item/review.ts';
import { reopen, restart, retry, sendToPc, stop } from './item/round.ts';
import { merge, notSame } from './item/same.ts';
import { sendBack } from './item/send-back.ts';
import { giveBack, handIn, takeOver } from './item/takeover.ts';
import { adopt, change, moveProject, retriage } from './item/triage.ts';
import { undoItem } from './item/undo.ts';
import { linkIdentity, unknownPerson, unlinkIdentity } from './members/identities.ts';
import {
  deactivate,
  invite,
  memberDepartments,
  memberRolesAction,
  resetPassword,
  revokeInvite,
} from './members/people.ts';
import { addRole, deleteRoleAction, editRole } from './members/roles.ts';
import { addUnit, deleteUnit, editUnit, unitProjects } from './members/units.ts';
import { letGo, retest } from './release/decide.ts';
import { approveMerge, rejectMerge } from './release/merge.ts';
import { mergeMain, retryStep, toProduction } from './release/production.ts';
import { toTest } from './release/to-test.ts';
import { drop, handOver, splitOff } from './request/follow.ts';
import { newRequest } from './request/new.ts';
import { answerPlace, attachRepo, lookAgain, notHere } from './request/place.ts';
import { checkAccounts, recheck as recheckSpace, tryBuild } from './settings/checks.ts';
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

/** 做完能撤回的（level 为 undoable） */
const CAN_UNDO = [addAttachment, adopt, change, moveProject, takeOver];

/** 撤回一张单上刚做的事 */
export const undo = undoItem(CAN_UNDO);

export const ACTIONS = checkActions([
  sendBack,
  approve,
  retry,
  reopen,
  stop,
  restart,
  takeOver,
  giveBack,
  handIn,
  complete,
  platformDone,
  recallDecide,
  merge,
  notSame,
  answer,
  sendQuestion,
  skipQuestion,
  resendQuestion,
  retriage,
  adopt,
  change,
  moveProject,
  undo,
  addAttachment,
  markSeen,
  markDoubt,
  recheck,
  sendToPc,
  newRequest,
  answerPlace,
  attachRepo,
  notHere,
  lookAgain,
  splitOff,
  handOver,
  drop,
  toTest,
  approveMerge,
  rejectMerge,
  retest,
  letGo,
  mergeMain,
  toProduction,
  retryStep,
  // 设置 · 项目
  recheckSpace,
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
  // 设置 · 成员与身份
  invite,
  revokeInvite,
  deactivate,
  memberDepartments,
  resetPassword,
  memberRolesAction,
  addUnit,
  editUnit,
  unitProjects,
  deleteUnit,
  addRole,
  editRole,
  deleteRoleAction,
  linkIdentity,
  unlinkIdentity,
  unknownPerson,
]);
