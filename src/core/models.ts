import { z } from 'zod';
import {
  getProviderPreset,
  PROVIDER_PRESETS,
  type LlmProviderId,
  type ModelTier,
  type ProviderModelOption,
} from './providers';

export type ModelOption = ProviderModelOption;

// Default DeepSeek entries remain exported for backward compatibility.
export const builtInModels: ModelOption[] = getProviderPreset('deepseek').models.slice(0, 2);

export function modelsForProvider(provider?: LlmProviderId): ModelOption[] {
  return getProviderPreset(provider).models;
}

/** Non-chat model patterns (embeddings, audio, image/video gen, rerank, moderation) that cannot be used for travel planning. */
const NON_CHAT_MODEL_RE = /(?:^|[/:._-])(embed(?:ding)?s?|bge|rerank(?:er)?|whisper|tts|speech|audio|transcribe|realtime|dall-e|gpt-image|imagen|sora|veo|flux|stable-diffusion|sdxl|kolors|moderation|omni-moderation|guard|shieldgemma|davinci|babbage|curie|ada|codex-edit)(?:$|[/:._-])/i;

export function isChatCapableModelId(id: string): boolean {
  return !NON_CHAT_MODEL_RE.test(id);
}

const VENDOR_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  deepseek: 'DeepSeek',
  'deepseek-ai': 'DeepSeek',
  qwen: 'Qwen',
  'meta-llama': 'Meta',
  meta: 'Meta',
  'x-ai': 'xAI',
  xai: 'xAI',
  mistralai: 'Mistral',
  mistral: 'Mistral',
  moonshotai: 'Moonshot',
  moonshot: 'Moonshot',
  thudm: 'Zhipu',
  zhipuai: 'Zhipu',
  'z-ai': 'Zhipu',
  cohere: 'Cohere',
  perplexity: 'Perplexity',
  nvidia: 'NVIDIA',
  minimax: 'MiniMax',
  '01-ai': '01.AI',
  baichuan: 'Baichuan',
  stepfun: 'StepFun',
  bytedance: 'ByteDance',
};

export function inferModelVendor(id: string, provider?: LlmProviderId): string {
  const slashIdx = id.indexOf('/');
  if (slashIdx > 0) {
    const prefix = id.slice(0, slashIdx).toLowerCase();
    if (VENDOR_LABELS[prefix]) return VENDOR_LABELS[prefix];
    return id.slice(0, slashIdx);
  }
  const lower = id.toLowerCase();
  if (lower.startsWith('claude')) return 'Anthropic';
  if (lower.startsWith('gpt-') || /^o[134](?:-|$)/.test(lower)) return 'OpenAI';
  if (lower.startsWith('gemini') || lower.startsWith('gemma')) return 'Google';
  if (lower.startsWith('deepseek')) return 'DeepSeek';
  if (lower.startsWith('qwen') || lower.startsWith('qwq')) return 'Qwen';
  if (lower.startsWith('glm')) return 'Zhipu';
  if (lower.startsWith('kimi') || lower.startsWith('moonshot')) return 'Moonshot';
  if (lower.startsWith('llama')) return 'Meta';
  if (lower.startsWith('grok')) return 'xAI';
  if (lower.startsWith('mistral') || lower.startsWith('mixtral')) return 'Mistral';
  return provider ? getProviderPreset(provider).name : '其他';
}

export function inferModelTier(id: string): ModelTier {
  const lower = id.toLowerCase();
  if (/(?:^|[/:._-])(r1|reasoner|o1|o3|o4|qwq|thinking|z1)(?:$|[/:._-])/.test(lower)) return 'reasoning';
  if (/(?:^|[/:._-])(flash|mini|nano|turbo|haiku|lite|air|small|fast|7b|8b|9b|4b|3b)(?:$|[/:._-])/.test(lower)) return 'fast';
  if (/(?:^|[/:._-])(pro|max|opus|sonnet|gpt-5|gpt-4\.1|v4|v3|235b|72b|70b|k2|4\.5)(?:$|[/:._-])/.test(lower)) return 'flagship';
  return 'balanced';
}

export function prettifyModelName(id: string, rawName?: string): string {
  const trimmed = (rawName || '').trim();
  if (trimmed && trimmed !== id) {
    // Strip redundant "Vendor: " prefix OpenRouter adds when we already show vendor badges
    const cleaned = trimmed.replace(/^[A-Za-z0-9. ]{2,20}:\s+/, '').trim();
    return cleaned || trimmed;
  }
  const tail = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
  return tail
    .replace(/[-_]+/g, ' ')
    .replace(/\b(gpt|glm|qwq)\b/gi, s => s.toUpperCase())
    .replace(/\b([a-z])/g, s => s.toUpperCase());
}

export function formatContextLength(tokens?: number): string {
  if (!tokens || !Number.isFinite(tokens) || tokens < 1000) return '';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

export const TIER_LABELS: Record<ModelTier, string> = {
  flagship: '主力规划',
  balanced: '均衡通用',
  fast: '轻量高速',
  reasoning: '深度推理',
};

const ALL_KNOWN_MODELS: Map<string, ModelOption> = new Map(
  PROVIDER_PRESETS.flatMap(preset => preset.models).map(item => [item.id, item]),
);

const VALID_MODEL_ID_RE = /^[a-zA-Z0-9._:/@-]{1,160}$/;

const rawModelEntrySchema = z.object({
  id: z.string().optional(),
  name: z.string().nullish(),
  description: z.string().nullish(),
  context_length: z.number().nullish(),
  max_context_length: z.number().nullish(),
}).passthrough();

const modelListEnvelopeSchema = z.union([
  z.object({ data: z.array(rawModelEntrySchema) }),
  z.object({ models: z.array(rawModelEntrySchema) }),
]);

export function parseModelList(value: unknown, provider?: LlmProviderId): ModelOption[] {
  const presets = modelsForProvider(provider);
  const parsed = modelListEnvelopeSchema.parse(value);
  const rows = 'data' in parsed ? parsed.data : parsed.models;
  const presetIndex = new Map(presets.map((item, idx) => [item.id, idx]));

  const unique = new Map<string, ModelOption>();
  for (const model of rows) {
    let rawId = (model.id || '').trim();
    if (provider === 'gemini' && rawId.startsWith('models/')) {
      rawId = rawId.slice('models/'.length);
    }
    if (!rawId || !VALID_MODEL_ID_RE.test(rawId)) continue;

    const known = presets.find(item => item.id === rawId)
      || builtInModels.find(item => item.id === rawId)
      || ALL_KNOWN_MODELS.get(rawId);

    // Filter out non-chat models (embeddings, whisper, tts, image-gen, rerank) unless explicitly in presets.
    if (!known && !isChatCapableModelId(rawId)) continue;

    const rawCtx = typeof model.context_length === 'number' && model.context_length > 0
      ? model.context_length
      : typeof model.max_context_length === 'number' && model.max_context_length > 0
        ? model.max_context_length
        : undefined;
    const contextLength = rawCtx || known?.contextLength;
    if (known) {
      unique.set(rawId, {
        ...known,
        ...(contextLength ? { contextLength } : {}),
      });
    } else {
      const vendor = inferModelVendor(rawId, provider);
      const tier = inferModelTier(rawId);
      const displayName = prettifyModelName(rawId, model.name || undefined);
      const tierHint = tier === 'fast'
        ? '轻量快速对话模型'
        : tier === 'reasoning'
          ? '深度推理模型'
          : tier === 'flagship'
            ? '主力规划对话模型'
            : '当前服务商账户可用的对话模型';
      unique.set(rawId, {
        id: rawId,
        name: displayName,
        description: `${vendor} · ${tierHint}`,
        tier,
        vendor,
        ...(contextLength ? { contextLength } : {}),
      });
    }
  }
  if (!unique.size) throw new Error('服务暂未返回可用对话模型');

  return [...unique.values()].sort((a, b) => {
    const recDiff = Number(Boolean(b.recommended)) - Number(Boolean(a.recommended));
    if (recDiff !== 0) return recDiff;
    const aPreset = presetIndex.has(a.id) ? presetIndex.get(a.id)! : Number.POSITIVE_INFINITY;
    const bPreset = presetIndex.has(b.id) ? presetIndex.get(b.id)! : Number.POSITIVE_INFINITY;
    if (aPreset !== bPreset) return aPreset - bPreset;
    return a.name.localeCompare(b.name, 'en');
  });
}
