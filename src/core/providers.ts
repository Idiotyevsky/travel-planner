import type { Settings } from './types';

export type LlmProviderId =
  | 'deepseek'
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'qwen'
  | 'zhipu'
  | 'kimi'
  | 'siliconflow'
  | 'ollama'
  | 'custom';

export type SearchProviderId = 'auto' | 'bocha' | 'tavily';
export type LlmSlot = 'primary' | 'fast';
export type ModelTier = 'flagship' | 'balanced' | 'fast' | 'reasoning';

export type ProviderModelOption = {
  id: string;
  name: string;
  description: string;
  recommended?: boolean;
  fastRecommended?: boolean;
  tier?: ModelTier;
  vendor?: string;
  contextLength?: number;
};

export type ProviderPreset = {
  id: LlmProviderId;
  name: string;
  tagline: string;
  baseUrl: string;
  requiresKey: boolean;
  /** True when `/models` can be queried publicly without an API key (e.g. OpenRouter, local Ollama). */
  publicModelList?: boolean;
  supportsThinking: boolean;
  keyPlaceholder: string;
  defaultModel: string;
  defaultFastModel?: string;
  models: ProviderModelOption[];
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    tagline: '中文理解强、性价比高，自带官方联网搜索',
    baseUrl: 'https://api.deepseek.com',
    requiresKey: true,
    supportsThinking: true,
    keyPlaceholder: 'sk-...',
    defaultModel: 'deepseek-flash',
    defaultFastModel: 'deepseek-flash',
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash', description: '日常旅行规划 · 响应快、费用较低', recommended: true, fastRecommended: true, tier: 'fast', vendor: 'DeepSeek' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: '复杂多日行程与多条件比较旗舰', recommended: true, tier: 'flagship', vendor: 'DeepSeek' },
      { id: 'deepseek-chat', name: 'DeepSeek Chat (V3)', description: '标准通用对话与稳定工具调用', tier: 'balanced', vendor: 'DeepSeek' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner (R1)', description: '深度慢思考推理，适合复杂交通与预算权衡', tier: 'reasoning', vendor: 'DeepSeek' },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    tagline: 'GPT-4.1 / GPT-5 / o4 系列，工具调用与多语种稳定',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    supportsThinking: false,
    keyPlaceholder: 'sk-...',
    defaultModel: 'gpt-4.1',
    defaultFastModel: 'gpt-4.1-mini',
    models: [
      { id: 'gpt-4.1', name: 'GPT-4.1', description: '复杂多日行程规划与综合推理主力', recommended: true, tier: 'flagship', vendor: 'OpenAI' },
      { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', description: '响应迅速、高性价比，适合顾问与日常规划', recommended: true, fastRecommended: true, tier: 'fast', vendor: 'OpenAI' },
      { id: 'gpt-4.1-nano', name: 'GPT-4.1 Nano', description: '极速极低成本，适合轻量提取与润色', fastRecommended: true, tier: 'fast', vendor: 'OpenAI' },
      { id: 'gpt-5', name: 'GPT-5', description: '新一代综合旗舰，深度规划与细节把控更强', tier: 'flagship', vendor: 'OpenAI' },
      { id: 'gpt-5-mini', name: 'GPT-5 Mini', description: '新一代轻量高速主力，兼顾推理与速度', fastRecommended: true, tier: 'balanced', vendor: 'OpenAI' },
      { id: 'gpt-4o', name: 'GPT-4o', description: '经典均衡多模态通用模型', tier: 'balanced', vendor: 'OpenAI' },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', description: '经济型轻量通用模型', tier: 'fast', vendor: 'OpenAI' },
      { id: 'o4-mini', name: 'o4-mini', description: '高性价比深度推理模型，适合复杂路线与换乘优化', tier: 'reasoning', vendor: 'OpenAI' },
      { id: 'o3', name: 'o3', description: '高阶逻辑推理模型', tier: 'reasoning', vendor: 'OpenAI' },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    tagline: '一个 Key 聚合 Claude / GPT / Gemini / DeepSeek 等数百款模型',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    publicModelList: true,
    supportsThinking: false,
    keyPlaceholder: 'sk-or-v1-...',
    defaultModel: 'openai/gpt-4.1',
    defaultFastModel: 'openai/gpt-4.1-mini',
    models: [
      { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', description: '文笔细腻、行程策划与工具调度表现极佳', recommended: true, tier: 'flagship', vendor: 'Anthropic' },
      { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', description: '文笔细腻、行程策划与工具调度表现极佳', recommended: true, tier: 'flagship', vendor: 'Anthropic' },
      { id: 'anthropic/claude-3.7-sonnet', name: 'Claude 3.7 Sonnet', description: '均衡推理与细腻中文旅行文案', tier: 'flagship', vendor: 'Anthropic' },
      { id: 'anthropic/claude-3.5-haiku', name: 'Claude 3.5 Haiku', description: '轻量快速的 Claude 顾问模型', fastRecommended: true, tier: 'fast', vendor: 'Anthropic' },
      { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: '超长上下文深度行程规划与资料整合', recommended: true, tier: 'flagship', vendor: 'Google' },
      { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '极速高性价比，适合旅行顾问与文案润色', recommended: true, fastRecommended: true, tier: 'fast', vendor: 'Google' },
      { id: 'openai/gpt-4.1', name: 'GPT-4.1', description: '稳定精准的多步骤工具调用旗舰', recommended: true, tier: 'flagship', vendor: 'OpenAI' },
      { id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 Mini', description: '均衡快捷的 OpenAI 轻量模型', recommended: true, fastRecommended: true, tier: 'fast', vendor: 'OpenAI' },
      { id: 'openai/o4-mini', name: 'o4-mini', description: '复杂路线与多条件权衡推理模型', tier: 'reasoning', vendor: 'OpenAI' },
      { id: 'deepseek/deepseek-chat-v3-0324', name: 'DeepSeek V3', description: '中文出行规划高性价比之选', recommended: true, tier: 'balanced', vendor: 'DeepSeek' },
      { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1', description: '深度思考推理模型', tier: 'reasoning', vendor: 'DeepSeek' },
      { id: 'qwen/qwen3-235b-a22b', name: 'Qwen 3 235B', description: '通义千问开源旗舰，中文风物知识丰富', tier: 'flagship', vendor: 'Qwen' },
      { id: 'x-ai/grok-3-mini-beta', name: 'Grok 3 Mini', description: '快速响应与推理兼备', tier: 'fast', vendor: 'xAI' },
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    tagline: '官方 OpenAI 兼容端点，百万上下文与高速响应',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
    supportsThinking: false,
    keyPlaceholder: 'AIza...',
    defaultModel: 'gemini-2.5-flash',
    defaultFastModel: 'gemini-2.5-flash-lite',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: '长上下文深度多日行程规划旗舰', recommended: true, tier: 'flagship', vendor: 'Google' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '速度与质量均衡，适合日常规划与顾问', recommended: true, fastRecommended: true, tier: 'balanced', vendor: 'Google' },
      { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite', description: '极速低延迟，适合轻量问答与路线提炼', fastRecommended: true, tier: 'fast', vendor: 'Google' },
      { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', description: '成熟稳定的高性价比快速模型', tier: 'fast', vendor: 'Google' },
      { id: 'gemini-2.0-flash-lite', name: 'Gemini 2.0 Flash Lite', description: '极低开销的轻量模型', tier: 'fast', vendor: 'Google' },
    ],
  },
  {
    id: 'qwen',
    name: '通义千问',
    tagline: '阿里云百炼 DashScope 兼容接口，国内直连稳定',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresKey: true,
    supportsThinking: false,
    keyPlaceholder: 'sk-...',
    defaultModel: 'qwen-plus',
    defaultFastModel: 'qwen-turbo',
    models: [
      { id: 'qwen-max', name: 'Qwen Max', description: '旗舰中文综合规划模型，细节与地理理解强', recommended: true, tier: 'flagship', vendor: 'Qwen' },
      { id: 'qwen-plus', name: 'Qwen Plus', description: '均衡速度、费用与规划质量，推荐日常主力', recommended: true, tier: 'balanced', vendor: 'Qwen' },
      { id: 'qwen-turbo', name: 'Qwen Turbo', description: '轻量快速，适合旅行顾问对话与润色', fastRecommended: true, tier: 'fast', vendor: 'Qwen' },
      { id: 'qwen-flash', name: 'Qwen Flash', description: '新一代超快低价模型', fastRecommended: true, tier: 'fast', vendor: 'Qwen' },
      { id: 'qwen3-235b-a22b', name: 'Qwen 3 235B', description: '通义千问 3 开源大参数旗舰', tier: 'flagship', vendor: 'Qwen' },
      { id: 'qwq-plus', name: 'QwQ Plus', description: '深度推理模型，适合复杂行程权衡', tier: 'reasoning', vendor: 'Qwen' },
      { id: 'qwen-long', name: 'Qwen Long', description: '超长文本上下文模型，适合消化大量游记攻略', tier: 'balanced', vendor: 'Qwen' },
    ],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    tagline: '智谱开放平台，中文风物与工具调用表现好',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresKey: true,
    supportsThinking: true,
    keyPlaceholder: '智谱 API Key',
    defaultModel: 'glm-4.5-air',
    defaultFastModel: 'glm-4.5-flash',
    models: [
      { id: 'glm-4.5', name: 'GLM-4.5', description: '旗舰强推理与多步骤工具调度', recommended: true, tier: 'flagship', vendor: 'Zhipu' },
      { id: 'glm-4.5-air', name: 'GLM-4.5 Air', description: '高性价比均衡主力模型', recommended: true, tier: 'balanced', vendor: 'Zhipu' },
      { id: 'glm-4.5-flash', name: 'GLM-4.5 Flash', description: '轻量极速，适合顾问问答与润色', fastRecommended: true, tier: 'fast', vendor: 'Zhipu' },
      { id: 'glm-4-plus', name: 'GLM-4 Plus', description: '稳定成熟的通用旗舰模型', tier: 'balanced', vendor: 'Zhipu' },
      { id: 'glm-4-flash', name: 'GLM-4 Flash', description: '经济高速的轻量对话模型', fastRecommended: true, tier: 'fast', vendor: 'Zhipu' },
      { id: 'glm-z1-air', name: 'GLM-Z1 Air', description: '轻量级深度思考推理模型', tier: 'reasoning', vendor: 'Zhipu' },
    ],
  },
  {
    id: 'kimi',
    name: '月之暗面 Kimi',
    tagline: '长文本阅读与中文旅行文风自然优雅',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresKey: true,
    supportsThinking: false,
    keyPlaceholder: 'sk-...',
    defaultModel: 'kimi-k2-0711-preview',
    defaultFastModel: 'kimi-k2-turbo-preview',
    models: [
      { id: 'kimi-k2-0711-preview', name: 'Kimi K2', description: '强 Agent 工具调度与优雅中文表达主力', recommended: true, tier: 'flagship', vendor: 'Moonshot' },
      { id: 'kimi-k2-turbo-preview', name: 'Kimi K2 Turbo', description: 'K2 高速版，响应更快，适合顾问与润色', recommended: true, fastRecommended: true, tier: 'fast', vendor: 'Moonshot' },
      { id: 'kimi-latest', name: 'Kimi Latest', description: '自动跟踪最新官方主线版本', tier: 'balanced', vendor: 'Moonshot' },
      { id: 'moonshot-v1-auto', name: 'Moonshot Auto', description: '自动按上下文长度路由计费', tier: 'balanced', vendor: 'Moonshot' },
      { id: 'moonshot-v1-32k', name: 'Moonshot 32K', description: '中等上下文日常对话与行程整理', fastRecommended: true, tier: 'fast', vendor: 'Moonshot' },
      { id: 'moonshot-v1-128k', name: 'Moonshot 128K', description: '长文档与多日深度攻略整合', tier: 'balanced', vendor: 'Moonshot' },
    ],
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    tagline: '国内高速推理托管，汇聚 DeepSeek / Qwen / Kimi / GLM 开源旗舰',
    baseUrl: 'https://api.siliconflow.cn/v1',
    requiresKey: true,
    supportsThinking: false,
    keyPlaceholder: 'sk-...',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    defaultFastModel: 'Qwen/Qwen3-32B',
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3', description: '高性价比中文主力规划模型', recommended: true, tier: 'flagship', vendor: 'DeepSeek' },
      { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek R1', description: '深度思考推理模型', tier: 'reasoning', vendor: 'DeepSeek' },
      { id: 'Qwen/Qwen3-235B-A22B', name: 'Qwen 3 235B', description: '通义千问 3 旗舰大参数模型', recommended: true, tier: 'flagship', vendor: 'Qwen' },
      { id: 'Qwen/Qwen3-32B', name: 'Qwen 3 32B', description: '响应快、工具调用准，适合顾问与日常规划', fastRecommended: true, tier: 'balanced', vendor: 'Qwen' },
      { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B', description: '稳定均衡的中文开源主力', tier: 'balanced', vendor: 'Qwen' },
      { id: 'Qwen/Qwen2.5-14B-Instruct', name: 'Qwen 2.5 14B', description: '轻量快速、费用极低', fastRecommended: true, tier: 'fast', vendor: 'Qwen' },
      { id: 'THUDM/GLM-4-32B-0414', name: 'GLM-4 32B', description: '智谱开源中文均衡模型', tier: 'balanced', vendor: 'Zhipu' },
      { id: 'moonshotai/Kimi-K2-Instruct', name: 'Kimi K2 Instruct', description: '开源 Kimi K2，中文行文自然', tier: 'flagship', vendor: 'Moonshot' },
    ],
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    tagline: '运行在本机，无需 API Key，自动读取你已安装的本地模型',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    publicModelList: true,
    supportsThinking: false,
    keyPlaceholder: '本地 Ollama 通常无需填写 Key',
    defaultModel: 'qwen2.5:14b',
    defaultFastModel: 'qwen2.5:7b',
    models: [
      { id: 'qwen3:14b', name: 'Qwen 3 14B', description: '新一代本地中文规划与工具调用推荐', recommended: true, tier: 'flagship', vendor: 'Qwen' },
      { id: 'qwen2.5:14b', name: 'Qwen 2.5 14B', description: '成熟稳定的本地中文工具调用主力', recommended: true, tier: 'balanced', vendor: 'Qwen' },
      { id: 'qwen3:8b', name: 'Qwen 3 8B', description: '显存友好、速度快的本地顾问模型', fastRecommended: true, tier: 'fast', vendor: 'Qwen' },
      { id: 'qwen2.5:7b', name: 'Qwen 2.5 7B', description: '低显存快速本地模型', fastRecommended: true, tier: 'fast', vendor: 'Qwen' },
      { id: 'deepseek-r1:14b', name: 'DeepSeek R1 14B', description: '本地深度推理模型', tier: 'reasoning', vendor: 'DeepSeek' },
      { id: 'gemma3:12b', name: 'Gemma 3 12B', description: 'Google 轻量开源本地模型', tier: 'balanced', vendor: 'Google' },
      { id: 'llama3.3:latest', name: 'Llama 3.3 70B', description: '大显存环境下的 Meta 开源主力', tier: 'flagship', vendor: 'Meta' },
    ],
  },
  {
    id: 'custom',
    name: '自定义兼容接口',
    tagline: '任意 OpenAI 兼容中转站、企业网关或 LM Studio，填入地址后可自动拉取模型列表',
    baseUrl: '',
    requiresKey: false,
    supportsThinking: false,
    keyPlaceholder: '按接口要求填写 Key（本机服务可留空）',
    defaultModel: 'gpt-4.1-mini',
    defaultFastModel: 'gpt-4.1-mini',
    models: [],
  },
];

const PRESET_MAP = new Map<LlmProviderId, ProviderPreset>(
  PROVIDER_PRESETS.map(preset => [preset.id, preset]),
);

export function getProviderPreset(id?: string): ProviderPreset {
  if (id && PRESET_MAP.has(id as LlmProviderId)) {
    return PRESET_MAP.get(id as LlmProviderId)!;
  }
  return PRESET_MAP.get('deepseek')!;
}

export function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.replace(/\/chat\/completions$/i, '');
}

export function isLocalBaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}

export type ResolvedLlmEndpoint = {
  slot: LlmSlot;
  provider: LlmProviderId;
  providerName: string;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
  supportsThinking: boolean;
  hasKey: boolean;
  ready: boolean;
  usingFastOverride: boolean;
};

/** Resolve active LLM provider, baseUrl, model, and readiness for either the `primary` or `fast` task slot. */
export function resolveLlmEndpoint(settings: Settings, slot: LlmSlot = 'primary'): ResolvedLlmEndpoint {
  const useFast = slot === 'fast' && Boolean(settings.fastEnabled && settings.fastModel?.trim());
  const provider: LlmProviderId = (useFast ? settings.fastProvider : settings.provider) || 'deepseek';
  const preset = getProviderPreset(provider);
  const rawBaseUrl = useFast ? settings.fastBaseUrl : settings.baseUrl;
  const baseUrl = normalizeBaseUrl(rawBaseUrl) || preset.baseUrl;
  const model = ((useFast ? settings.fastModel : settings.model) || '').trim() || preset.defaultModel;
  const requiresKey = provider === 'custom'
    ? Boolean(baseUrl && !isLocalBaseUrl(baseUrl))
    : preset.requiresKey;
  const hasKey = useFast ? Boolean(settings.hasFastKey) : Boolean(settings.hasKey);
  const ready = Boolean(model && baseUrl && (!requiresKey || hasKey));
  return {
    slot: useFast ? 'fast' : 'primary',
    provider,
    providerName: preset.name,
    baseUrl,
    model,
    requiresKey,
    supportsThinking: preset.supportsThinking,
    hasKey,
    ready,
    usingFastOverride: useFast,
  };
}

/** True when the requested slot (primary or fast) is ready to execute LLM calls (supports keyless local Ollama). */
export function canUseLlm(settings: Settings, slot: LlmSlot = 'primary'): boolean {
  return resolveLlmEndpoint(settings, slot).ready;
}

/**
 * Prepare an OpenAI-compatible chat payload for the resolved slot:
 * - Selects the slot's model ID;
 * - Automatically strips provider-specific `thinking` field when the target endpoint does not support it;
 * - Tags `__slot: 'fast'` ONLY when an independent fast slot override is active (keeps primary payloads untouched).
 */
export function prepareChatPayload(
  payload: Record<string, unknown>,
  settings: Settings,
  slot: LlmSlot = 'primary',
): Record<string, unknown> {
  const endpoint = resolveLlmEndpoint(settings, slot);
  const next: Record<string, unknown> = {
    ...payload,
    model: endpoint.model || payload.model,
  };
  if ('thinking' in next) {
    const thinkingObj = next.thinking as { type?: string } | undefined;
    if (endpoint.provider === 'qwen') {
      if (thinkingObj?.type === 'disabled') {
        next.enable_thinking = false;
      }
      delete next.thinking;
    } else if (!endpoint.supportsThinking) {
      delete next.thinking;
    }
  }
  if (endpoint.usingFastOverride) {
    next.__slot = 'fast';
  }
  return next;
}
