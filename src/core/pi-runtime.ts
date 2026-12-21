import { Agent, type AgentOptions, type AgentTool, type StreamFn } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
  type Usage,
} from '@earendil-works/pi-ai';
import { z } from 'zod';
import { request, streamCounselChat } from '../platform/bridge';
import type { ApiSession } from './api-session';
import { prepareChatPayload, resolveLlmEndpoint, type LlmSlot } from './providers';
import type { Settings } from './types';
import { parseToolArguments, retryRejected } from './tool-result';

const openAiChoiceSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    message: z.object({
      content: z.string().nullish(),
      reasoning_content: z.string().nullish(),
      tool_calls: z.array(z.object({
        id: z.string(),
        type: z.literal('function'),
        function: z.object({
          name: z.string(),
          arguments: z.string(),
        }),
      })).optional(),
    }),
  })).min(1),
  usage: z.object({
    prompt_tokens: z.number().optional(),
    completion_tokens: z.number().optional(),
    total_tokens: z.number().optional(),
    prompt_cache_hit_tokens: z.number().optional(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).optional(),
  }).optional(),
  model: z.string().optional(),
  id: z.string().optional(),
});

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Build a Pi Model descriptor matching the user's configured Shitu model & slot. */
export function shituPiModel(settings: Settings, slot: LlmSlot = 'primary'): Model<'openai-completions'> {
  const endpoint = resolveLlmEndpoint(settings, slot);
  const id = endpoint.model || settings.model || 'deepseek-chat';
  const reasoning = /reasoner|r1|pro|o1|o3|o4/i.test(id);
  return {
    id,
    name: id,
    api: 'openai-completions',
    provider: endpoint.provider,
    baseUrl: endpoint.baseUrl || 'shitu://bridge/chat',
    reasoning,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
  };
}

function textFromContent(content: string | (TextContent | { type: string; text?: string })[]): string {
  if (typeof content === 'string') return content;
  return content
    .map(part => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

/** Convert Pi's unified Message[] + systemPrompt into the OpenAI-compatible payload expected by Shitu's Rust/preview chat bridge. */
export function piContextToChatMessages(context: Context): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (context.systemPrompt?.trim()) {
    out.push({ role: 'system', content: context.systemPrompt });
  }
  for (const msg of context.messages as Message[]) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: textFromContent(msg.content) });
      continue;
    }
    if (msg.role === 'assistant') {
      const textParts = msg.content
        .filter((part): part is TextContent => part.type === 'text')
        .map(part => part.text)
        .join('');
      const toolCalls = msg.content
        .filter((part): part is ToolCall => part.type === 'toolCall')
        .map(call => ({
          id: call.id,
          type: 'function' as const,
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          },
        }));
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: textParts || (toolCalls.length ? null : ''),
      };
      if (toolCalls.length) entry.tool_calls = toolCalls;
      out.push(entry);
      continue;
    }
    if (msg.role === 'toolResult') {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: textFromContent(msg.content),
      });
    }
  }
  return out;
}

function mapUsage(rawUsage?: z.infer<typeof openAiChoiceSchema>['usage']): Usage {
  if (!rawUsage) return { ...EMPTY_USAGE, cost: { ...EMPTY_USAGE.cost } };
  const input = rawUsage.prompt_tokens ?? 0;
  const output = rawUsage.completion_tokens ?? 0;
  const cacheRead = rawUsage.prompt_cache_hit_tokens ?? rawUsage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    totalTokens: rawUsage.total_tokens ?? input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export type ShituStreamConfig = {
  onCounselText?:(text:string)=>void;
  settings: Settings;
  slot?: LlmSlot;
  session?: ApiSession;
  stage?: string;
  essential?: boolean;
  keepModels?: number;
  maxTokens?: number;
  thinking?: 'disabled' | 'enabled';
  /** Optional hook to force a specific tool choice on the current turn. */
  toolChoice?: () => unknown;
  onResponse?:(finish:string,malformed:number)=>void;
  /** Optional hard cap on serialized payload size (chars). */
  maxInputChars?: number;
  /** Optional hook invoked right before each chat request (e.g. round budget checks). */
  beforeRequest?: (payload: Record<string, unknown>) => void | Promise<void>;
};

/**
 * Create a Pi-compatible StreamFn backed by Shitu's secure Tauri/local `chat` bridge.
 *
 * Security & compatibility:
 * - Never reads or exposes API keys in the WebView; delegates to Rust Credential Manager / preview bridge.
 * - Routes usage accounting through `ApiSession` when provided.
 * - Encodes runtime errors & aborts into Pi's `AssistantMessageEventStream` protocol (never throws).
 */
export function createShituStreamFn(config: ShituStreamConfig): StreamFn {
  return (model: Model<any>, context: Context, options?: SimpleStreamOptions) => {
    const stream = createAssistantMessageEventStream();

    const makeBaseMessage = (): AssistantMessage => ({
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { ...EMPTY_USAGE, cost: { ...EMPTY_USAGE.cost } },
      stopReason: 'stop',
      timestamp: Date.now(),
    });

    void (async () => {
      const partial = makeBaseMessage();
      stream.push({ type: 'start', partial: { ...partial, content: [] } });

      try {
        const signal = options?.signal ?? new AbortController().signal;
        if (signal.aborted) {
          throw new DOMException('已取消当前请求', 'AbortError');
        }

        const tools = (context.tools || []).map(tool => ({
          type: 'function' as const,
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        }));

        const messages = piContextToChatMessages(context);
        const toolChoice = config.toolChoice?.();
        const rawPayload: Record<string, unknown> = {
          model: config.settings.model || model.id,
          messages,
          max_tokens: options?.maxTokens ?? config.maxTokens ?? 3200,
          stream: false,
          thinking: { type: config.thinking ?? 'disabled' },
          ...(tools.length ? { tools } : {}),
          ...(toolChoice ? { tool_choice: toolChoice } : {}),
        };
        const payload = prepareChatPayload(rawPayload, config.settings, config.slot || 'primary');

        if (config.maxInputChars && JSON.stringify(payload).length > config.maxInputChars) {
          throw new Error('模型输入超过本轮大小上限，请缩小上下文后重试。');
        }

        await config.beforeRequest?.(payload);

        const raw = await retryRejected(
          () => config.session
            ? config.session.request('chat', payload, signal, {
                stage: config.stage || 'advisor',
                essential: config.essential,
                keepModels: config.keepModels,
              })
            : config.onCounselText ? streamCounselChat(payload,signal,config.onCounselText) : request('chat', payload, signal),
          signal,
        );

        const parsed = openAiChoiceSchema.parse(raw);
        const choice = parsed.choices[0];
        const msg = choice.message;
        const content: (TextContent | ThinkingContent | ToolCall)[] = [];

        if (msg.reasoning_content) {
          const idx = content.length;
          const block: ThinkingContent = { type: 'thinking', thinking: msg.reasoning_content };
          content.push(block);
          const snap = { ...partial, content: [...content] };
          stream.push({ type: 'thinking_start', contentIndex: idx, partial: snap });
          stream.push({ type: 'thinking_delta', contentIndex: idx, delta: msg.reasoning_content, partial: snap });
          stream.push({ type: 'thinking_end', contentIndex: idx, content: msg.reasoning_content, partial: snap });
        }

        if (msg.content) {
          const idx = content.length;
          const block: TextContent = { type: 'text', text: msg.content };
          content.push(block);
          const snap = { ...partial, content: [...content] };
          stream.push({ type: 'text_start', contentIndex: idx, partial: snap });
          stream.push({ type: 'text_delta', contentIndex: idx, delta: msg.content, partial: snap });
          stream.push({ type: 'text_end', contentIndex: idx, content: msg.content, partial: snap });
        }

        let malformed=0;
        for (const tc of msg.tool_calls || []) {
          const idx = content.length;
          let args: Record<string, unknown> = {};
          try {
            const parsedArgs = parseToolArguments(tc.function.arguments);
            if (parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)) {
              args = parsedArgs as Record<string, unknown>;
            }
          } catch {
            malformed++;
            args = {};
          }
          const block: ToolCall = {
            type: 'toolCall',
            id: tc.id,
            name: tc.function.name,
            arguments: args,
          };
          content.push(block);
          const snap = { ...partial, content: [...content] };
          stream.push({ type: 'toolcall_start', contentIndex: idx, partial: snap });
          stream.push({ type: 'toolcall_delta', contentIndex: idx, delta: tc.function.arguments, partial: snap });
          stream.push({ type: 'toolcall_end', contentIndex: idx, toolCall: block, partial: snap });
        }

        config.onResponse?.(choice.finish_reason||'unknown',malformed);
        const hasToolCalls = content.some(part => part.type === 'toolCall');
        const stopReason = hasToolCalls
          ? 'toolUse'
          : choice.finish_reason === 'length'
            ? 'length'
            : 'stop';

        const finalMessage: AssistantMessage = {
          ...partial,
          content,
          responseModel: parsed.model,
          responseId: parsed.id,
          usage: mapUsage(parsed.usage),
          stopReason,
          timestamp: Date.now(),
        };

        stream.push({ type: 'done', reason: stopReason, message: finalMessage });
        stream.end(finalMessage);
      } catch (error) {
        const aborted = Boolean(options?.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
        const errorMessage = error instanceof Error ? error.message : String(error || '模型请求失败');
        const failedMessage: AssistantMessage = {
          ...partial,
          content: [],
          stopReason: aborted ? 'aborted' : 'error',
          errorMessage,
          timestamp: Date.now(),
        };
        stream.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: failedMessage });
        stream.end(failedMessage);
      }
    })();

    return stream;
  };
}

/** Convenience factory creating a Pi Agent pre-wired to Shitu's secure Tauri/local chat bridge. */
export function createShituPiAgent(options: {
  settings: Settings;
  systemPrompt: string;
  tools: AgentTool<any>[];
  streamConfig?: Omit<ShituStreamConfig, 'settings'>;
  agentOptions?: Omit<AgentOptions, 'streamFn' | 'initialState'>;
}): Agent {
  const model = shituPiModel(options.settings, options.streamConfig?.slot || 'primary');
  return new Agent({
    ...options.agentOptions,
    streamFn: createShituStreamFn({
      settings: options.settings,
      ...options.streamConfig,
    }),
    initialState: {
      systemPrompt: options.systemPrompt,
      model,
      thinkingLevel: options.streamConfig?.thinking === 'enabled' ? 'medium' : 'off',
      tools: options.tools,
      messages: [],
    },
  });
}

// ============================================================================
// Live Mid-Run Planning Steering Queue (fed into Pi's getSteeringMessages hook)
// ============================================================================

const planningSteeringQueue: string[] = [];

/** Queue a user steering note to be injected into the active Pi planning loop at the next turn drain point. */
export function enqueuePlanningSteering(instruction: string): void {
  const clean = instruction.trim();
  if (!clean) return;
  planningSteeringQueue.push(clean);
}

/** Drain all queued planning steering instructions (called by Pi's `getSteeringMessages`). */
export function drainPlanningSteering(): string[] {
  if (!planningSteeringQueue.length) return [];
  return planningSteeringQueue.splice(0, planningSteeringQueue.length);
}

/** Clear any leftover steering instructions when a planning job ends or resets. */
export function clearPlanningSteering(): void {
  planningSteeringQueue.length = 0;
}
