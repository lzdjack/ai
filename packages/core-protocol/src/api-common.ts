// What every endpoint shares (docs/07 §3.2): the error body, and the answer of one that only says it
// went through.
import { Type, type Static } from 'typebox';

/** every error: `code` as `<domain>.<reason>`, `message` in the caller's locale */
export const ApiError = Type.Object({
  code: Type.String(),
  message: Type.String(),
  data: Type.Optional(Type.Unknown()),
});
export type ApiError = Static<typeof ApiError>;

export const Ok = Type.Object({ ok: Type.Boolean() });
export type Ok = Static<typeof Ok>;
