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

/** a screen recording that goes with a new ticket (06 §17.1 第 17 条) */
export const RECORDING_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export const RECORDING_LIMIT = 100 * 1024 * 1024;
/** what a person may put on a new ticket: screenshots and screen recordings */
export const TICKET_FILE_TYPES = [...ATTACHMENT_TYPES, ...RECORDING_TYPES] as const;
export type TicketFileType = (typeof TICKET_FILE_TYPES)[number];
export const isRecording = (type: string) => (RECORDING_TYPES as readonly string[]).includes(type);

/**
 * POST …/tickets/:id/attachments (pictures) and …/projects/:id/attachments (for a ticket about to be
 * made): the file itself is the body, its type the content-type, its name here.
 */
export const UploadAttachmentQuery = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 200 }),
});
export type UploadAttachmentQuery = Static<typeof UploadAttachmentQuery>;

/** …/projects/:id/attachments only: `file_id` is made by the caller, a file sent again under it is kept once */
export const UploadTicketFileQuery = Type.Object({
  ...UploadAttachmentQuery.properties,
  file_id: Type.Optional(Type.String({ format: 'uuid' })),
});
export type UploadTicketFileQuery = Static<typeof UploadTicketFileQuery>;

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

/** a file the ticket was made with, in the order given: read like any evidence */
export const TicketFile = Type.Object({
  id: Type.String(),
  name: Type.String(),
  content_type: Type.String(),
  size_bytes: Type.Integer(),
});
export type TicketFile = Static<typeof TicketFile>;
