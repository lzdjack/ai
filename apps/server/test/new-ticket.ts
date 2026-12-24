// A ticket for a test that is about what happens to one: made as `POST /requests` makes it once the place is known
// (06 §16.20.1), without asking how the words came in, which requests.int.test.ts and intake.int.test.ts test.
import type { Db } from '../src/db/client.ts';
import { withWorkspaceTx } from '../src/db/client.ts';
import { createTicket, type NewTicket, ticketSummary } from '../src/service/ticket-service.ts';

/** The ticket as lists show it, with the flow of its first round, which waits for nobody unless the test says so. */
export async function newTicket(
  db: Db,
  at: { workspaceId: string; projectId: string; userId: string },
  t: Pick<NewTicket, 'title'> & Partial<NewTicket>,
) {
  const { workspaceId, projectId, userId } = at;
  const { ticket, flowId } = await withWorkspaceTx(db, { userId, workspaceId }, (tx, ctx) =>
    createTicket(tx, ctx, { projectId, createdBy: userId, body: 'x', ...t }),
  );
  return { ...ticketSummary(ticket), flow_id: flowId! };
}
