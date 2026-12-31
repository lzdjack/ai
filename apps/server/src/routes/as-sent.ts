// Fastify's validator turns values into the first type a union lists: a number written to an item would
// arrive as text and null as ''. Where the type of what is sent matters, a body is checked as it came.
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { ApiFailure } from '../service/errors.ts';

export const asSent = {
  validatorCompiler:
    ({ schema }: { schema: TSchema }) =>
    (value: unknown) =>
      Value.Check(schema, value)
        ? { value }
        : { error: new ApiFailure(400, 'common.invalid_request') },
};
