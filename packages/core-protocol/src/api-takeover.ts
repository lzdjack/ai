// 「我来接手」(docs/06 §3.1, §5.6): a fixer takes a running round over, works on its fix/ branch
// locally and hands the result to the machine gate.
import type { AiClaim } from './api-ai-task.ts';
import { Type, type Static } from 'typebox';
import type { BrowserRepro } from './browser-repro.ts';
import {
  RestartFrom,
  type DeliveryDecision,
  type DiagnosisCategory,
  type RestartChoices,
} from './api-tickets.ts';

/** GET …/tickets/:id/takeover: what the person needs to go on locally. */
export interface TakeoverInfo {
  branch: string;
  repos: {
    repo: string;
    /** without credentials */
    clone_url: string;
    base_ref: string;
    /** the branch on the code platform; null: not pushed there yet */
    remote_head: string | null;
    /** false: the platform could not be asked, remote_head says nothing */
    reachable: boolean;
    /** what the Bot's last finished AI step changed ("M src/a.ts"); it may not have been pushed */
    bot_files: string[];
  }[];
  /** the round's test environment */
  env_url: string | null;
  /** the steps the hand-over may go on from, every node of the version listed */
  restart: RestartChoices;
}

/** POST …/tickets/:id/self-delivery 「提交人工交付」 */
export const SelfDeliveryRequest = Type.Object({
  root_cause: Type.String({ minLength: 1, maxLength: 5000 }),
  summary: Type.String({ minLength: 1, maxLength: 5000 }),
  verification: Type.String({ minLength: 1, maxLength: 5000 }),
  /** the step to go on from; the template's on_human_takeover_submit when left out */
  restart_node_key: Type.Optional(RestartFrom),
});
export type SelfDeliveryRequest = Static<typeof SelfDeliveryRequest>;

/** What a person's hand-over puts into the replay step (06 §5.7). */
export interface HumanDelivery {
  root_cause: string;
  summary: string;
  verification: string;
  /** repository name → the branch head the server saw when it was handed over */
  heads: Record<string, string>;
}

/**
 * What the task of a workflow AI step hands to the machine check (06 §16.2 D6, §16.12 step 4): its
 * commits are on the round's branch already, pushed through the Git proxy; heads as the proxy
 * recorded them. Unlike a person's hand-over it is held to the test guard and the ratchet.
 */
export interface TaskDelivery extends HumanDelivery {
  task_id: string;
  /** repo/path of the tests that show the bug, for the replay to run before and after */
  repro_tests: string[];
  /** the model the task's session asked (the round's route, else the workspace's) */
  model: string | null;
  /** its explanation, each sentence with the checks that show it (06 §16.12 step 8) */
  claims: AiClaim[];
  /** what it settled by itself this round (06 §16.20.1 U2) */
  decisions: DeliveryDecision[];
  /** what it did not do or did not test, in its own words */
  not_done: string[];
  /**
   * No code has to change (06 §5.7 no_code_fix): the task pushed only `repro_tests`, which the replay
   * runs on the code as it is and which must pass.
   */
  diagnosis?: { category: DiagnosisCategory; attempts: string[]; next_step?: string };
  /** steps that show the bug on a page, for the replay to run on both builds (06 §16.21) */
  browser_repro?: BrowserRepro;
  /** why the change is not checked on a page, in the AI's words for the reviewer */
  no_browser_repro?: string;
}

/**
 * The acceptance check written blind for the work item (06 §16.12 第 2 步): new test files on the
 * branch of the task that wrote it, which saw only the code before the change. The replay lays them
 * over the base, the fix and the fix taken back out: they must fail, pass, and fail again.
 */
export interface AcceptanceHandover {
  id: string;
  branch: string;
  /** the commit the tests are in, per repo name of the plan */
  heads: Record<string, string>;
  /** repo/path of the test files */
  tests: string[];
  /** a line the failing run on the base must print, e.g. the assertion's expected value */
  expected: string;
}
