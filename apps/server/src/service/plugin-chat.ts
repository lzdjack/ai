// A plugin's call the AI made in a chat that did not wait for its end (docs/10 §12.6): it goes on by
// itself, and what became of it is told in that chat, by a work of its own.
import { sql } from 'drizzle-orm';
import type { McpToolResult } from '@cloudcraft/core-protocol';
import type { Tx } from '../db/client.ts';
import { postAiInbox } from '../ai/inbox.ts';
import { UNANSWERED } from '../ai/outlet.ts';
import { resultOf } from './plugin-answer.ts';
import { material } from './assistant-tools.ts';

/** The AI's call as its chat knows it: where to tell the end, and the claim it settles. */
export interface ChatCall {
  session_id: string;
  outlet: { durableSessionId: string; token: number; callKey: string };
  /** what the AI called, in its own words */
  tool: string;
}

/** Nothing says whether it was done; what the AI is to do about it, the same said at once or later. */
export const UNSURE =
  'The plugin did not answer, so nobody knows whether this was done. Do NOT do it again. If the same plugin has a tool that only reads, use it to find out. If you cannot find out, tell the person you are not sure whether it was done and ask them to look.';
/** Still going on past what a chat waits. */
export const WORKING =
  'Still running. It goes on in the background and you will be told in this chat when it ends. Tell the person you are on it and will say when it is done; do not call it again, and do not say it is done yet.';

export async function tellChat(
  tx: Tx,
  userId: string,
  c: ChatCall,
  out: { result: McpToolResult | null; error: string | null; unsure?: true },
) {
  // told as the person the chat belongs to: whoever finishes the call may not see it
  await tx.execute(sql`select set_config('app.current_user_id', ${userId}, true)`);
  const status = out.error === null ? 'succeeded' : out.unsure ? 'in_doubt' : 'failed';
  await tx.execute(sql`
    select sys_finish_ai_outlet(
      nullif(current_setting('app.current_workspace_id', true), '')::uuid,
      ${c.outlet.durableSessionId}::uuid, ${c.outlet.token}::bigint, ${c.outlet.callKey}, ${status},
      ${status === 'in_doubt' ? UNANSWERED : null})`);
  const how =
    out.error === null
      ? `It is done. ${material(resultOf(out.result!))}`
      : out.unsure
        ? UNSURE
        : `It was not done: ${material(out.error.slice(0, 2000))}`;
  await postAiInbox(tx, {
    sessionId: c.session_id,
    clientMsgId: `plugin:${c.outlet.callKey}`,
    kind: 'material',
    payload: {
      text: `The plugin call you left running (${c.tool}) has ended. ${how}\nTell the person how it went in a sentence or two.`,
      hidden: true,
    },
  });
}
