// Small schema shapes the contracts share.
import { Type, type TSchema } from 'typebox';

/** `T | null`: a union with null (OpenAPI 3.0 reads it as `nullable`) */
export const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

/** a collection (07 §3.2): `{items, next_cursor, has_more}` */
export const Page = <T extends TSchema>(item: T) =>
  Type.Object({
    items: Type.Array(item),
    next_cursor: Nullable(Type.String()),
    has_more: Type.Boolean(),
  });
