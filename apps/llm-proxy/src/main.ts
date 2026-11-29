// Model proxy process: `pnpm llm-proxy`. The only process that reads the model API key.
import { loadConfig } from '@cloudcraft/config';
import { controlSocketPath, proxyKeyPath, startLlmProxy } from './control.ts';

const c = loadConfig();
const upstream =
  c.CC_LLM_BASE_URL && c.CC_LLM_MODEL && c.CC_LLM_API_KEY
    ? {
        api: c.CC_LLM_API ?? ('openai-responses' as const),
        baseUrl: c.CC_LLM_BASE_URL,
        apiKey: c.CC_LLM_API_KEY,
        model: c.CC_LLM_MODEL,
      }
    : null;
if (!upstream)
  console.warn(
    '[llm-proxy] CC_LLM_BASE_URL / CC_LLM_MODEL / CC_LLM_API_KEY are not set: only workspaces with their own model can run',
  );
const controlSocket = controlSocketPath(c.CC_DATA_DIR);
const p = await startLlmProxy({
  upstream,
  keyFile: proxyKeyPath(c.CC_DATA_DIR),
  port: c.CC_LLM_PROXY_PORT,
  controlSocket,
});
console.log(`[llm-proxy] model traffic on 127.0.0.1:${p.info.port}, control on ${controlSocket}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.once(sig, () => void p.close().then(() => process.exit(0)));
