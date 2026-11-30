// The tool loop in the three protocols: what goes out, and what comes back (docs/06 §11.1).
import { describe, expect, it } from 'vitest';
import { chatBody, chatReply, type LlmApi } from './index.ts';

const tool = {
  name: 'find',
  description: 'finds',
  parameters: { type: 'object', properties: { q: { type: 'string' } } },
};
/** a response that calls find twice, the second time with arguments that are not JSON */
const RESPONSES: Record<LlmApi, unknown> = {
  'openai-completions': {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'find', arguments: '{"q":"x"}' } },
            { id: 'c2', type: 'function', function: { name: 'find', arguments: '{oops' } },
          ],
        },
      },
    ],
  },
  'openai-responses': {
    output: [
      { type: 'reasoning', id: 'r1' },
      { type: 'function_call', call_id: 'c1', name: 'find', arguments: '{"q":"x"}' },
      { type: 'function_call', call_id: 'c2', name: 'find', arguments: '{oops' },
    ],
  },
  'anthropic-messages': {
    content: [
      { type: 'text', text: 'let me look' },
      { type: 'tool_use', id: 'c1', name: 'find', input: { q: 'x' } },
      { type: 'tool_use', id: 'c2', name: 'find', input: null },
    ],
  },
};

describe('工具调用', () => {
  it.each(Object.keys(RESPONSES) as LlmApi[])(
    '%s：读出调用，带结果原样送回，最后一步不再许调',
    (api) => {
      const reply = chatReply(api, RESPONSES[api]);
      expect(reply.calls).toEqual([
        { id: 'c1', name: 'find', args: { q: 'x' } },
        { id: 'c2', name: 'find', args: null },
      ]);
      const body = chatBody(api, 'm', {
        system: 's',
        maxTokens: 10,
        tools: [tool],
        noMoreTools: true,
        turns: [
          { role: 'user', text: 'hi' },
          {
            role: 'tools',
            raw: reply.raw,
            results: [
              { id: 'c1', text: 'one' },
              { id: 'c2', text: 'error' },
            ],
          },
        ],
      });
      const sent = {
        'openai-completions': body.messages,
        'openai-responses': body.input,
        'anthropic-messages': body.messages,
      }[api] as Record<string, unknown>[];
      const raw = RESPONSES[api] as Record<string, unknown[]>;
      switch (api) {
        case 'openai-completions':
          expect(sent.slice(2)).toEqual([
            (raw.choices![0] as { message: unknown }).message,
            { role: 'tool', tool_call_id: 'c1', content: 'one' },
            { role: 'tool', tool_call_id: 'c2', content: 'error' },
          ]);
          expect(body.tools).toEqual([{ type: 'function', function: tool }]);
          expect(body.tool_choice).toBe('none');
          break;
        case 'openai-responses':
          expect(sent.slice(1)).toEqual([
            ...raw.output!,
            { type: 'function_call_output', call_id: 'c1', output: 'one' },
            { type: 'function_call_output', call_id: 'c2', output: 'error' },
          ]);
          expect(body.tool_choice).toBe('none');
          break;
        case 'anthropic-messages':
          expect(sent.slice(1)).toEqual([
            { role: 'assistant', content: raw.content },
            {
              role: 'user',
              content: [
                { type: 'tool_result', tool_use_id: 'c1', content: 'one' },
                { type: 'tool_result', tool_use_id: 'c2', content: 'error' },
              ],
            },
          ]);
          expect(body.tool_choice).toEqual({ type: 'none' });
      }
    },
  );
});
