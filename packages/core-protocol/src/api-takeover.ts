// 「我来接手」(docs/06 §3.1, §5.6): a fixer takes a running round over, works on its fix/ branch
// locally and hands the result to the machine gate.
import { Type, type Static } from 'typebox';
import { RestartFrom, type RestartChoices } from './api-tickets.ts';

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
