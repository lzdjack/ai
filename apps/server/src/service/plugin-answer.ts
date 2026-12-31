// What a plugin answered, as text and as the model gets it.
import { maskSecrets, maskSecretsIn, type McpToolResult } from '@cloudcraft/core-protocol';

export const textOf = (r: McpToolResult) => r.content.map((c) => c.text).join('\n');

const RESULT_CHARS = 8_000;

/** What the model gets of a plugin's answer: what looks like a password is masked first (§16.20.1 第 48 条). */
export const resultOf = (r: McpToolResult) => {
  const structured = r.structuredContent && maskSecretsIn(r.structuredContent);
  return {
    text: maskSecrets(textOf(r)).text.slice(0, RESULT_CHARS),
    ...(structured && JSON.stringify(structured).length <= RESULT_CHARS ? { structured } : {}),
  };
};
