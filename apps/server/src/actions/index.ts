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
import { letGo, retest } from './release/decide.ts';
import { approveMerge, rejectMerge } from './release/merge.ts';
import { mergeMain, retryStep, toProduction } from './release/production.ts';
import { toTest } from './release/to-test.ts';
import { drop, handOver, splitOff } from './request/follow.ts';
import { newRequest } from './request/new.ts';
import { answerPlace, attachRepo, lookAgain, notHere } from './request/place.ts';
import { checkAccounts, recheck as recheckSpace, tryBuild } from './settings/checks.ts';
import { addEnvironment, addProduction, deleteAccount } from './settings/environments.ts';
import { deleteLog, logSettings, openLogs } from './settings/logs.ts';
import {
  keepEvidence,
  noOwner,
  removeProject,
  removeRepo,
  toggleSkill,
} from './settings/project.ts';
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
  deleteAccount,
  logSettings,
  openLogs,
  deleteLog,
  noOwner,
  toggleSkill,
  keepEvidence,
  removeRepo,
  removeProject,
  editFlow,
  usePreset,
  publishFlow,
  activateFlow,
]);
