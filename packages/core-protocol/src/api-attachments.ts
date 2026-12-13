// A person's pictures on a ticket (M3d-3, 06 §13.6 item 4): a phone photo or screenshot sent back with a
// review or asked about with the ticket's AI. Kept as an evidence of kind `attachment`.
import { Type, type Static } from 'typebox';

/**
 * A person's picture for a send-back or the ticket's AI (M3d-3): a phone photo or screenshot, kept as an
 * evidence of kind `attachment` and read like any evidence (`GET …/evidence/:id`).
 */
export const ATTACHMENT_TYPES = ['image/jpeg', 'image/png'] as const;
export const ATTACHMENT_LIMIT = 10 * 1024 * 1024;
/** at most this many pictures go with one send-back or question */
export const ATTACHMENTS_PER_MESSAGE = 6;

/** POST /v1/workspaces/:ws/tickets/:id/attachments */
export const UploadAttachmentRequest = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 200 }),
  content_type: Type.Union([Type.Literal('image/jpeg'), Type.Literal('image/png')]),
  data_base64: Type.String({ minLength: 1, maxLength: Math.ceil((ATTACHMENT_LIMIT * 4) / 3) + 4 }),
});
export type UploadAttachmentRequest = Static<typeof UploadAttachmentRequest>;

/** the upload's answer, and a picture that goes with a send-back or a question: the evidence to read and its name */
export const TicketAttachment = Type.Object({
  id: Type.String(),
  name: Type.String(),
});
export type TicketAttachment = Static<typeof TicketAttachment>;

/** pictures to take along: the caller's own attachments of this ticket, or its rounds' screenshots */
export const AttachmentIds = Type.Array(Type.String({ format: 'uuid' }), {
  maxItems: ATTACHMENTS_PER_MESSAGE,
});
