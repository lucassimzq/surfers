/**
 * Presets for Your own API's Add endpoint sheet: services that publish an OpenAI- or Anthropic-format URL for coding
 * agents, and local servers. A preset only fills the form; Test asks the URL itself for its models. `models` are
 * filled in when a service doesn't list its models, so the sheet still has something to offer.
 * URLs from each service's own docs for Claude Code and OpenAI clients (Dec 2026).
 */
export interface ApiPreset {
  id: string;
  name: string;
  baseUrl: string;
  format: 'openai' | 'anthropic';
  /** Where to get a key; missing for local servers, which need none. */
  keyUrl?: string;
  models?: string[];
}

export const API_PRESETS: ApiPreset[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', format: 'openai', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', baseUrl: 'https://api.moonshot.ai/anthropic', format: 'anthropic', keyUrl: 'https://platform.kimi.ai/console/api-keys', models: ['kimi-k3.1-pro', 'kimi-k3'] },
  { id: 'zai', name: 'Z.ai (GLM)', baseUrl: 'https://api.z.ai/api/anthropic', format: 'anthropic', keyUrl: 'https://z.ai/manage-apikey/apikey-list', models: ['glm-5.4', 'glm-5.3-flash'] },
  { id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.io/anthropic', format: 'anthropic', keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key', models: ['MiniMax-M4', 'MiniMax-M4-Highspeed'] },
  { id: 'qwen', name: 'Qwen (Alibaba)', baseUrl: 'https://dashscope-intl.aliyuncs.com/apps/anthropic', format: 'anthropic', keyUrl: 'https://modelstudio.console.alibabacloud.com/', models: ['qwen4-max', 'qwen3.8-flash'] },
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', format: 'openai' },
  { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', format: 'openai' },
  { id: 'litellm', name: 'LiteLLM', baseUrl: 'http://localhost:4000/v1', format: 'openai' },
];

/** The models field after a Test: the service's own list, unless you typed names yourself. A preset's names only stand in until then. */
export function modelsAfterTest(typed: string, preset: string[] | undefined, found: { models: string[]; unlisted?: boolean }): string {
  const untouched = !typed.trim() || typed.trim() === (preset || []).join(', ');
  return untouched && !found.unlisted && found.models.length ? found.models.join(', ') : typed;
}

/** A local server on this computer, which takes no key. */
export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}
