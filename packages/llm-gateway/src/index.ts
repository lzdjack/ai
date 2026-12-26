// The three model protocols by name and address (docs/06 §5.4), shared by the model proxy and whoever opens
// a round with it, and reading the text out of an answer. Asking goes through packages/durable-session.

export type LlmApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

/** Path (after the proxy's /llm prefix, or the upstream base URL) of each protocol's one endpoint. */
export const LLM_ENDPOINTS: Record<LlmApi, string> = {
  'openai-completions': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/v1/messages',
};

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** The answer's text out of a non-streamed response; '' when there is none. */
export function chatText(api: LlmApi, body: unknown): string {
  const j = obj(body);
  switch (api) {
    case 'openai-completions': {
      const m = arr(j.choices)[0]?.message as Json | undefined;
      return typeof m?.content === 'string' ? m.content : '';
    }
    case 'openai-responses':
      if (typeof j.output_text === 'string') return j.output_text;
      return arr(j.output)
        .filter((o) => o.type === 'message')
        .flatMap((o) => arr(o.content))
        .map((c) => (typeof c.text === 'string' ? c.text : ''))
        .join('');
    case 'anthropic-messages':
      return arr(j.content)
        .map((c) => (c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
        .join('');
  }
}
