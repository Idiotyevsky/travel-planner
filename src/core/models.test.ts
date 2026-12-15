import { describe, expect, it } from 'vitest';
import { builtInModels, formatContextLength, inferModelTier, inferModelVendor, isChatCapableModelId, parseModelList } from './models';

describe('可选择的模型列表', () => {
  it('连接前即可选择内置模型，官方返回列表会去重并保留新增模型', () => {
    expect(builtInModels.map(model => model.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    const models = parseModelList({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }, { id: 'deepseek-flash' }, { id: 'new-model', name: '新模型' }] });
    expect(models).toHaveLength(3); expect(models[0].id).toBe('deepseek-flash');
    expect(models.find(model => model.id === 'new-model')?.name).toBe('新模型');
  });
  it('无有效模型或返回异常时保留可明确识别的错误，不产生手填名称', () => {
    expect(() => parseModelList({ data: [] })).toThrow();
    expect(() => parseModelList({ data: [{ id: '<script>' }] })).toThrow();
  });
  it('自动过滤非对话模型并完整保留大量可用模型不截断', () => {
    expect(isChatCapableModelId('text-embedding-3-large')).toBe(false);
    expect(isChatCapableModelId('whisper-1')).toBe(false);
    expect(isChatCapableModelId('tts-1-hd')).toBe(false);
    expect(isChatCapableModelId('dall-e-3')).toBe(false);
    expect(isChatCapableModelId('BAAI/bge-reranker-v2-m3')).toBe(false);
    expect(isChatCapableModelId('anthropic/claude-sonnet-4')).toBe(true);
    expect(isChatCapableModelId('gpt-4.1')).toBe(true);

    const synthetic = Array.from({ length: 45 }, (_, idx) => ({
      id: `openai/gpt-model-${idx + 1}`,
      name: `OpenAI: GPT Model ${idx + 1}`,
      context_length: 128000,
      description: 'x'.repeat(600),
    }));
    const models = parseModelList({
      data: [
        { id: 'text-embedding-3-small' },
        { id: 'whisper-1' },
        { id: 'anthropic/claude-sonnet-4', context_length: 200000 },
        ...synthetic,
      ],
    }, 'openrouter');
    expect(models).toHaveLength(46);
    expect(models[0].id).toBe('anthropic/claude-sonnet-4');
    expect(models[0].contextLength).toBe(200000);
    expect(formatContextLength(models[0].contextLength)).toBe('200K');
    expect(formatContextLength(1000000)).toBe('1M');
    expect(inferModelVendor('anthropic/claude-sonnet-4')).toBe('Anthropic');
    expect(inferModelTier('deepseek/deepseek-r1')).toBe('reasoning');
    expect(inferModelTier('google/gemini-2.5-flash')).toBe('fast');
  });
  it('兼容 Gemini models/ 前缀与 Ollama models 字段格式', () => {
    const gemini = parseModelList({
      data: [
        { id: 'models/gemini-2.5-flash' },
        { id: 'models/text-embedding-004' },
      ],
    }, 'gemini');
    expect(gemini.map(m => m.id)).toEqual(['gemini-2.5-flash']);

    const ollama = parseModelList({
      models: [
        { id: 'qwen3:14b' },
        { id: 'llama3.2:latest' },
      ],
    }, 'ollama');
    expect(ollama.map(m => m.id)).toEqual(['qwen3:14b', 'llama3.2:latest']);
  });
});
