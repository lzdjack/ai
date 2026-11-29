// Short model calls for the assistants (docs/06 §5.4 "对话助手不启容器", §11.1): one question, one
// answer, over the model proxy like every model request. The proxy pins upstream, endpoint and model
// and injects the key; this side only knows the round token it registered and the protocol.
// No streaming: the page waits for the whole answer (P11c).

export type LlmApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

/** Path (after the proxy's /llm prefix, or the upstream base URL) of each protocol's one endpoint. */
export const LLM_ENDPOINTS: Record<LlmApi, string> = {
  'openai-completions': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/v1/messages',
};

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface ChatRequest {
  system: string;
  turns: ChatTurn[];
  maxTokens: number;
}

/** The request body for one non-streamed answer. */
export function chatBody(api: LlmApi, model: string, r: ChatRequest): Record<string, unknown> {
  switch (api) {
    case 'openai-completions':
      return {
        model,
        messages: [
          { role: 'system', content: r.system },
          ...r.turns.map((t) => ({ role: t.role, content: t.text })),
        ],
      };
    case 'openai-responses':
      return {
        model,
        instructions: r.system,
        input: r.turns.map((t) => ({ role: t.role, content: t.text })),
        max_output_tokens: r.maxTokens,
      };
    case 'anthropic-messages':
      return {
        model,
        system: r.system,
        max_tokens: r.maxTokens,
        messages: r.turns.map((t) => ({ role: t.role, content: t.text })),
      };
  }
}

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** The answer's text out of a non-streamed response; '' when there is none. */
export function chatText(api: LlmApi, body: unknown): string {
  const j = (body && typeof body === 'object' ? body : {}) as Json;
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

export class ChatError extends Error {
  constructor(
    message: string,
    /** the HTTP status of the answer, 0 when none arrived */
    readonly status: number,
  ) {
    super(message);
  }
}

/** One answer through the model proxy, with a round token already registered for it. */
export async function chat(o: {
  /** http://127.0.0.1:<port>/llm */
  proxyUrl: string;
  token: string;
  api: LlmApi;
  model: string;
  request: ChatRequest;
  timeoutMs?: number;
}): Promise<string> {
  let r: Response;
  try {
    r = await fetch(`${o.proxyUrl}${LLM_ENDPOINTS[o.api]}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${o.token}`,
        ...(o.api === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01' } : {}),
      },
      body: JSON.stringify(chatBody(o.api, o.model, o.request)),
      signal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
    });
  } catch (e) {
    throw new ChatError((e as Error).name, 0);
  }
  const text = await r.text();
  if (!r.ok) throw new ChatError(`${r.status} ${text.slice(0, 300)}`, r.status);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ChatError('answer is not JSON', r.status);
  }
  return chatText(o.api, body);
}
