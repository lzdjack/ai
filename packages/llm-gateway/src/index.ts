// Short model calls for the assistants (docs/06 §5.4 "对话助手不启容器", §11.1): one question, one
// answer — or one step of a tool loop (the global assistant, M2d-1) — over the model proxy like every
// model request. The proxy pins upstream, endpoint and model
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

/** A tool the model may call; parameters is a JSON Schema of an object. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** null: what the model wrote is not a JSON object */
  args: Record<string, unknown> | null;
}

/** An answer that called tools, sent back as it came, and what those tools gave. */
export interface ToolTurn {
  role: 'tools';
  raw: unknown;
  results: { id: string; text: string }[];
}

export interface ChatRequest {
  system: string;
  turns: (ChatTurn | ToolTurn)[];
  maxTokens: number;
  tools?: ToolSpec[];
  /** the tools stay described (earlier turns used them) but may not be called any more */
  noMoreTools?: boolean;
}

export interface ChatReply {
  text: string;
  calls: ToolCall[];
  /** the model's own turn, for ToolTurn.raw */
  raw: unknown;
}

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** The request body for one non-streamed answer. */
export function chatBody(api: LlmApi, model: string, r: ChatRequest): Json {
  const tools = r.tools?.length ? r.tools : null;
  switch (api) {
    case 'openai-completions':
      return {
        model,
        messages: [
          { role: 'system', content: r.system },
          ...r.turns.flatMap((t): unknown[] =>
            t.role === 'tools'
              ? [
                  t.raw,
                  ...t.results.map((x) => ({ role: 'tool', tool_call_id: x.id, content: x.text })),
                ]
              : [{ role: t.role, content: t.text }],
          ),
        ],
        ...(tools
          ? {
              tools: tools.map((t) => ({ type: 'function', function: t })),
              ...(r.noMoreTools ? { tool_choice: 'none' } : {}),
            }
          : {}),
      };
    case 'openai-responses':
      return {
        model,
        instructions: r.system,
        input: r.turns.flatMap((t): unknown[] =>
          t.role === 'tools'
            ? [
                ...arr(t.raw),
                ...t.results.map((x) => ({
                  type: 'function_call_output',
                  call_id: x.id,
                  output: x.text,
                })),
              ]
            : [{ role: t.role, content: t.text }],
        ),
        max_output_tokens: r.maxTokens,
        ...(tools
          ? {
              tools: tools.map((t) => ({ type: 'function', ...t, strict: false })),
              ...(r.noMoreTools ? { tool_choice: 'none' } : {}),
            }
          : {}),
      };
    case 'anthropic-messages':
      return {
        model,
        system: r.system,
        max_tokens: r.maxTokens,
        messages: r.turns.flatMap((t): unknown[] =>
          t.role === 'tools'
            ? [
                { role: 'assistant', content: t.raw },
                {
                  role: 'user',
                  content: t.results.map((x) => ({
                    type: 'tool_result',
                    tool_use_id: x.id,
                    content: x.text,
                  })),
                },
              ]
            : [{ role: t.role, content: t.text }],
        ),
        ...(tools
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
              ...(r.noMoreTools ? { tool_choice: { type: 'none' } } : {}),
            }
          : {}),
      };
  }
}

/** Arguments as the two OpenAI protocols carry them: JSON in a string. */
function argsOf(v: unknown): Json | null {
  if (v === '' || v === undefined || v === null) return {};
  try {
    const j: unknown = JSON.parse(String(v));
    return j && typeof j === 'object' && !Array.isArray(j) ? (j as Json) : null;
  } catch {
    return null;
  }
}

/** The tools a non-streamed response calls, and the turn to send back with their results. */
export function chatReply(api: LlmApi, body: unknown): ChatReply {
  const j = obj(body);
  const text = chatText(api, body);
  switch (api) {
    case 'openai-completions': {
      const m = obj(arr(j.choices)[0]?.message);
      return {
        text,
        calls: arr(m.tool_calls).map((c) => ({
          id: String(c.id ?? ''),
          name: String(obj(c.function).name ?? ''),
          args: argsOf(obj(c.function).arguments),
        })),
        raw: m,
      };
    }
    case 'openai-responses':
      return {
        text,
        calls: arr(j.output)
          .filter((o) => o.type === 'function_call')
          .map((o) => ({
            id: String(o.call_id ?? ''),
            name: String(o.name ?? ''),
            args: argsOf(o.arguments),
          })),
        raw: arr(j.output),
      };
    case 'anthropic-messages':
      return {
        text,
        calls: arr(j.content)
          .filter((c) => c.type === 'tool_use')
          .map((c) => ({
            id: String(c.id ?? ''),
            name: String(c.name ?? ''),
            args: c.input && typeof c.input === 'object' ? (c.input as Json) : null,
          })),
        raw: arr(j.content),
      };
  }
}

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

export class ChatError extends Error {
  constructor(
    message: string,
    /** the HTTP status of the answer, 0 when none arrived */
    readonly status: number,
  ) {
    super(message);
  }
}

interface ChatCall {
  /** http://127.0.0.1:<port>/llm */
  proxyUrl: string;
  token: string;
  api: LlmApi;
  model: string;
  request: ChatRequest;
  timeoutMs?: number;
}

/** One answer's text through the model proxy, with a round token already registered for it. */
export async function chat(o: ChatCall): Promise<string> {
  return (await chatStep(o)).text;
}

/** One answer through the model proxy: its text, or the tools it wants to call first. */
export async function chatStep(o: ChatCall): Promise<ChatReply> {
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
  return chatReply(o.api, body);
}
