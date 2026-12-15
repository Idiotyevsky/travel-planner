import { describe, expect, it } from 'vitest';
import { parseModelList } from './models';
import { canUseLlm, normalizeBaseUrl, prepareChatPayload, resolveLlmEndpoint } from './providers';
import { planSchema, type Settings } from './types';

const baseSettings: Settings = {
  model: 'deepseek-v4-pro',
  provider: 'deepseek',
  searchEnabled: true,
  hasKey: true,
  hasAmapKey: false,
};

describe('multi-API provider routing and compatibility', () => {
  it('strips thinking field on non-DeepSeek/Zhipu endpoints, preserves it on DeepSeek/Zhipu, and translates to enable_thinking=false for Qwen', () => {
    const deepseekPayload = prepareChatPayload({ model: 'deepseek-v4-pro', messages: [], thinking: { type: 'disabled' } }, baseSettings, 'primary');
    expect(deepseekPayload.thinking).toEqual({ type: 'disabled' });
    expect(deepseekPayload.__slot).toBeUndefined();

    const qwenSettings: Settings = {
      ...baseSettings,
      provider: 'qwen',
      model: 'qwen3.6-plus',
    };
    const qwenPayload = prepareChatPayload({ model: 'old', messages: [], thinking: { type: 'disabled' } }, qwenSettings, 'primary');
    expect(qwenPayload.model).toBe('qwen3.6-plus');
    expect('thinking' in qwenPayload).toBe(false);
    expect(qwenPayload.enable_thinking).toBe(false);

    const openrouterSettings: Settings = {
      ...baseSettings,
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4',
    };
    const openrouterPayload = prepareChatPayload({ model: 'old', messages: [], thinking: { type: 'disabled' } }, openrouterSettings, 'primary');
    expect(openrouterPayload.model).toBe('anthropic/claude-sonnet-4');
    expect('thinking' in openrouterPayload).toBe(false);
    expect('enable_thinking' in openrouterPayload).toBe(false);
  });

  it('normalizes null and empty-string optional fields emitted by Qwen/Gemini/GPT in planSchema days', () => {
    const parsed = planSchema.shape.days.parse([
      {
        date: '2027-01-01',
        theme: '洪洞槐荫 · 广胜飞虹',
        city: '洪洞',
        timeZone: null,
        items: [
          {
            start: '08:00',
            end: '09:15',
            title: '临汾赴洪洞接驳',
            category: 'transport',
            description: '晨间搭乘城际大巴前往洪洞。',
            location: '临汾客运中心',
            transport: null,
            transportMode: null,
            bookingId: null,
            optionIndex: null,
            cost: 0,
            sourceIds: [],
            imageRefs: [],
          },
          {
            start: '18:00',
            end: '20:00',
            title: '老街夜游',
            category: 'sight',
            description: '缓步回店。',
            location: '鼓楼周边',
            transport: '步行',
            transportMode: '',
            bookingId: '',
            optionIndex: 0,
            cost: null,
            sourceIds: null,
            imageRefs: null,
          },
        ],
      },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].items[0].transport).toBe('');
    expect(parsed[0].items[0].transportMode).toBeUndefined();
    expect(parsed[0].items[0].bookingId).toBeUndefined();
    expect(parsed[0].items[1].transportMode).toBeUndefined();
    expect(parsed[0].items[1].sourceIds).toEqual([]);
  });

  it('routes fast slot independently when fastEnabled is true and falls back to primary otherwise', () => {
    const dualSettings: Settings = {
      ...baseSettings,
      fastEnabled: true,
      fastProvider: 'ollama',
      fastBaseUrl: 'http://127.0.0.1:11434/v1',
      fastModel: 'qwen2.5:14b',
      hasFastKey: false,
    };
    const fast = resolveLlmEndpoint(dualSettings, 'fast');
    expect(fast.provider).toBe('ollama');
    expect(fast.model).toBe('qwen2.5:14b');
    expect(fast.requiresKey).toBe(false);
    expect(fast.ready).toBe(true);
    expect(canUseLlm(dualSettings, 'fast')).toBe(true);

    const payload = prepareChatPayload({ model: 'deepseek-v4-pro', messages: [], thinking: { type: 'disabled' } }, dualSettings, 'fast');
    expect(payload.model).toBe('qwen2.5:14b');
    expect(payload.__slot).toBe('fast');
    expect('thinking' in payload).toBe(false);

    const singleSlot = resolveLlmEndpoint({ ...dualSettings, fastEnabled: false }, 'fast');
    expect(singleSlot.provider).toBe('deepseek');
    expect(singleSlot.model).toBe('deepseek-v4-pro');
  });

  it('allows keyless local Ollama and local custom gateways while requiring keys for remote endpoints', () => {
    expect(canUseLlm({ model: 'qwen2.5:14b', provider: 'ollama', searchEnabled: true, hasKey: false, hasAmapKey: false })).toBe(true);
    expect(canUseLlm({ model: 'local-llm', provider: 'custom', baseUrl: 'http://127.0.0.1:8080/v1', searchEnabled: true, hasKey: false, hasAmapKey: false })).toBe(true);
    expect(canUseLlm({ model: 'gpt-4.1', provider: 'custom', baseUrl: 'https://gateway.example.com/v1', searchEnabled: true, hasKey: false, hasAmapKey: false })).toBe(false);
    expect(normalizeBaseUrl('https://api.openai.com/v1/chat/completions/')).toBe('https://api.openai.com/v1');
  });

  it('parses OpenRouter slash IDs and Ollama colon IDs cleanly', () => {
    const parsed = parseModelList({
      data: [
        { id: 'anthropic/claude-sonnet-4' },
        { id: 'qwen2.5:14b', name: 'Qwen 2.5 14B' },
      ],
    }, 'openrouter');
    expect(parsed.map(m => m.id)).toContain('anthropic/claude-sonnet-4');
    expect(parsed.map(m => m.id)).toContain('qwen2.5:14b');
  });
});
