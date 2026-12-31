// 会话用的模型（docs/06 §16.2 D14）：协议细节用 pi-ai，地址和凭据每次请求时才向 route 要一份，所以会话记录里
// 只有一个固定的模型名，换网关、换模型、代理重启都不用改会话。
import {
  createModels,
  createProvider,
  lazyStream,
  normalizeContext,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Model,
  type Models,
  type ProviderStreams,
  type ThinkingLevel,
} from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';

export type { ProviderStreams };

const PROTOCOLS = {
  'openai-completions': openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  'anthropic-messages': anthropicMessagesApi,
};

/** 一次模型请求发到哪、凭什么发 */
export interface ModelRoute {
  api: keyof typeof PROTOCOLS;
  model: string;
  baseUrl: string;
  apiKey: string;
  /** 让模型想多深；不给就按模型自己的默认 */
  reasoning?: ThinkingLevel;
  /** 这个模型能看图；不能的，对话里已有的图发出去前换成一句文字 */
  images: boolean;
  /** 这次请求结束（答完、出错、被停）时调用一次 */
  close(): void;
}

const PROVIDER = 'cloudcraft';
const MODEL = 'default';
/** 各家模型不一样的地方都不猜：上下文多大由设置给，钱另外按用量算 */
const PLAIN = {
  provider: PROVIDER,
  reasoning: false,
  input: ['text', 'image'] as ('text' | 'image')[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
};

/** 不进会话、没有工具的一问一答（§16.1「都走同一个模型层」）：回答的文字；没答成就抛错，到没到时间看 `signal` */
export async function askOnce(
  r: Omit<ModelRoute, 'close' | 'images'>,
  o: { system: string; text: string; maxTokens: number; signal: AbortSignal },
): Promise<string> {
  const answer = await PROTOCOLS[r.api]()
    .streamSimple(
      {
        ...PLAIN,
        id: r.model,
        name: r.model,
        api: r.api,
        baseUrl: r.baseUrl,
        maxTokens: o.maxTokens,
      },
      normalizeContext({
        systemPrompt: o.system,
        messages: [{ role: 'user', content: o.text, timestamp: Date.now() }],
      }),
      { apiKey: r.apiKey, maxTokens: o.maxTokens, signal: o.signal, maxRetries: 0 },
    )
    .result();
  if (answer.stopReason === 'error' || answer.stopReason === 'aborted')
    throw new Error(answer.errorMessage ?? answer.stopReason);
  return answer.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

type Call = 'stream' | 'streamSimple';
const both = (make: (call: Call) => ProviderStreams['streamSimple']): ProviderStreams => ({
  stream: make('stream'),
  streamSimple: make('streamSimple'),
});

/** 每次请求先问 `route` 再按它说的协议发出去；问不到就当这次请求失败，由重试规则决定要不要再来 */
export const proxiedStreams = (route: () => Promise<ModelRoute>): ProviderStreams =>
  both(
    (call) => (model, context, options) =>
      lazyStream(
        model,
        async () => {
          const r = await route();
          const real: Model<Api> = {
            ...model,
            api: r.api,
            id: r.model,
            baseUrl: r.baseUrl,
            input: r.images ? ['text', 'image'] : ['text'],
            ...(r.reasoning ? { reasoning: true } : {}),
          };
          const think = r.reasoning ? { reasoning: r.reasoning } : {};
          return ending(
            PROTOCOLS[r.api]()[call](real, context, { ...options, ...think, apiKey: r.apiKey }),
            () => r.close(),
          );
        },
        undefined,
        options?.signal,
      ),
  );

async function* ending(
  source: AsyncIterable<AssistantMessageEvent>,
  done: () => void,
): AsyncGenerator<AssistantMessageEvent> {
  try {
    yield* source;
  } finally {
    done();
  }
}

export interface SessionModels {
  models: Models;
  ref: { provider: string; modelId: string };
}

/**
 * 把模型请求接成会话认得的那一个模型，并加两道控制：`enter` 在每次请求前调用（发版排空时用它挡住新请求），
 * 返回的函数在请求结束时调用；单次请求超过 `timeoutMs` 就断开，按可重试的错误算。
 */
export function sessionModels(
  streams: ProviderStreams,
  o: {
    contextWindow: number;
    maxTokens: number;
    timeoutMs: number;
    enter(signal: AbortSignal | undefined): Promise<() => void>;
    /** 一次请求有了结果（答完、出错、中途被停）：模型说自己用了多少、要做什么都在里面 */
    answered(answer: AssistantMessage): Promise<void>;
  },
): SessionModels {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: PROVIDER,
      name: PROVIDER,
      auth: { apiKey: { name: PROVIDER, resolve: () => Promise.resolve({ auth: {} }) } },
      models: [
        {
          ...PLAIN,
          id: MODEL,
          name: MODEL,
          api: 'openai-completions',
          baseUrl: '',
          contextWindow: o.contextWindow,
          maxTokens: o.maxTokens,
        },
      ],
      api: both(
        (call) => (model, context, options) =>
          lazyStream(
            model,
            async () => {
              const leave = await o.enter(options?.signal);
              const late = AbortSignal.timeout(o.timeoutMs);
              const signal = options?.signal ? AbortSignal.any([options.signal, late]) : late;
              return ending(
                counted(
                  inTime(streams[call](model, context, { ...options, signal }), () =>
                    Boolean(late.aborted && !options?.signal?.aborted),
                  ),
                  (answer) => o.answered(answer),
                ),
                leave,
              );
            },
            undefined,
            options?.signal,
          ),
      ),
    }),
  );
  return { models, ref: { provider: PROVIDER, modelId: MODEL } };
}

/** 先记下用了多少，再把结果交给会话：下一次请求看上限时已经算上这一次 */
async function* counted(
  source: AsyncIterable<AssistantMessageEvent>,
  answered: (answer: AssistantMessage) => Promise<void>,
): AsyncGenerator<AssistantMessageEvent> {
  for await (const e of source) {
    if (e.type === 'done') await answered(e.message);
    else if (e.type === 'error') await answered(e.error);
    yield e;
  }
}

/** 到时间断开的请求在协议层看来是「被取消」，这里改成可重试的超时错误 */
async function* inTime(
  source: AsyncIterable<AssistantMessageEvent>,
  late: () => boolean,
): AsyncGenerator<AssistantMessageEvent> {
  for await (const e of source)
    yield e.type === 'error' && late()
      ? {
          ...e,
          reason: 'error',
          error: { ...e.error, stopReason: 'error', errorMessage: 'model request timed out' },
        }
      : e;
}
