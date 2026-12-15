import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Type } from 'typebox';
import { demoTrip } from './demo';
import { runPiToolLoop, runToolAgent } from './agent-harness';
import { clearPlanningSteering, enqueuePlanningSteering } from './pi-runtime';
import { runTravelAdvisorTurn, type AdvisorProgress, type AdvisorRunController } from './travel-advisor-agent';
import type { Settings } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

const settings: Settings = {
  model: 'deepseek-chat',
  hasKey: true,
  hasAmapKey: false,
  searchEnabled: true,
};

function toolCallReply(name: string, args: unknown, id = `call_${Math.random().toString(36).slice(2, 8)}`) {
  return {
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
    usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
  };
}

function textReply(content: string) {
  return {
    choices: [{
      finish_reason: 'stop',
      message: { content },
    }],
    usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 },
  };
}

describe('pi-agent-core runtime integration', () => {
  beforeEach(() => {
    request.mockReset();
  });

  it('runs multi-turn Pi Agent advisor with inspect_trip_details -> mid-run steer() -> answer_travel_question', async () => {
    const trip = demoTrip();
    const seenPayloads: Array<{ messages: Array<{ role: string; content?: string }> }> = [];
    const progressEvents: AdvisorProgress[] = [];
    let controller: AdvisorRunController | undefined;

    let turn = 0;
    request.mockImplementation(async (_op: string, payload: { messages: Array<{ role: string; content?: string }> }) => {
      seenPayloads.push(structuredClone(payload));
      turn++;
      if (turn === 1) {
        return toolCallReply('inspect_trip_details', { topic: 'budget' }, 'call_inspect_1');
      }
      return toolCallReply('answer_travel_question', {
        reply: '按当前预算拆解，若保留拙政园并改用轻简午饭，人均还能宽裕百余元。',
        followUps: ['帮我把午饭换轻简一点'],
      }, 'call_answer_2');
    });

    const result = await runTravelAdvisorTurn({
      trip,
      activeDayIndex: 0,
      history: [],
      userMessage: '帮我看看这份预算还能怎么省一点？',
      settings,
      signal: new AbortController().signal,
      onController: c => { controller = c; },
      onProgress: step => {
        progressEvents.push(step);
        // Simulate user mid-run steering right when the advisor executes turn 1's read-only tool
        if (step.phase === 'tool' && step.toolName === 'inspect_trip_details') {
          controller?.steer('但一定要保留拙政园');
        }
      },
    });

    expect(result.kind).toBe('answer');
    expect(result.reply).toContain('拙政园');
    expect(result.toolTrace).toEqual(['inspect_trip_details', 'answer_travel_question']);
    expect(progressEvents.some(e => e.phase === 'steered')).toBe(true);
    // Verify the steered user message was actually injected into turn 2's LLM request by pi-agent-core
    expect(seenPayloads).toHaveLength(2);
    expect(seenPayloads[1].messages.some(m => m.role === 'user' && m.content?.includes('一定要保留拙政园'))).toBe(true);
  });

  it('gracefully returns a clean answer when model responds in plain text without tool calls', async () => {
    const trip = demoTrip();
    request.mockResolvedValueOnce(textReply('西湖晨间微凉，建议带一件防风外套并穿好走的平底鞋。'));

    const result = await runTravelAdvisorTurn({
      trip,
      activeDayIndex: 0,
      history: [],
      userMessage: '明天穿什么合适？',
      settings,
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('answer');
    expect(result.reply).toContain('防风外套');
  });

  it('enforces read-only tool deduplication and ResearchEvent telemetry inside runPiToolLoop', async () => {
    const lookupParams = Type.Object({ query: Type.String() });
    const executeSpy = vi.fn(async (_id: string, params: unknown) => {
      const { query } = params as { query: string };
      return {
        content: [{ type: 'text' as const, text: `结果：${query}` }],
        details: { query },
      };
    });

    let turn = 0;
    request.mockImplementation(async () => {
      turn++;
      if (turn === 1) return toolCallReply('lookup', { query: '平江路' }, 'c1');
      if (turn === 2) return toolCallReply('lookup', { query: '平江路' }, 'c2'); // duplicate read-only call
      return textReply('已完成整理');
    });

    const events: string[] = [];
    const loop = await runPiToolLoop({
      settings,
      signal: new AbortController().signal,
      systemPrompt: 'test',
      userPrompt: '查询平江路',
      readOnlyTools: ['lookup'],
      maxRounds: 4,
      tools: [{
        name: 'lookup',
        label: '查询',
        description: '只读查询',
        parameters: lookupParams,
        execute: executeSpy,
      }],
      onEvent: ev => events.push(`${ev.tool}:${ev.status}`),
    });

    // Second identical read-only call must be blocked by Pi beforeToolCall hook
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(loop.rounds).toBe(3);
    expect(events).toContain('lookup:success');
  });

  it('injects live planning steering notes into Pi-native runToolAgent via getSteeringMessages', async () => {
    clearPlanningSteering();
    const seenMessages: Array<Array<{ role: string; content?: string | null }>> = [];
    let done = false;
    let turn = 0;

    request.mockImplementation(async (_op: string, payload: { messages: Array<{ role: string; content?: string | null }> }) => {
      seenMessages.push(structuredClone(payload.messages));
      turn++;
      if (turn === 1) return toolCallReply('search_web', { q: '苏州酒店' }, 'c_plan_1');
      return toolCallReply('finish_research', { ok: true }, 'c_plan_2');
    });

    const piEventTypes: string[] = [];
    const result = await runToolAgent({
      settings,
      signal: new AbortController().signal,
      stage: 'research',
      messages: [{ role: 'user', content: '规划苏州两日游' }],
      tools: [
        { type: 'function', function: { name: 'search_web', parameters: { type: 'object' } } },
        { type: 'function', function: { name: 'finish_research', parameters: { type: 'object' } } },
      ],
      remaining: () => (done ? [] : ['research']),
      onPiEvent: ev => piEventTypes.push(ev.type),
      execute: async name => {
        if (name === 'search_web') {
          // User types mid-run steering note during active research
          enqueuePlanningSteering('改住金鸡湖附近，不要住平江路');
          return { results: ['A', 'B'] };
        }
        done = true;
        return { accepted: true };
      },
    });

    expect(result.status).toBe('completed');
    expect(piEventTypes).toContain('agent_start');
    expect(piEventTypes).toContain('tool_execution_start');
    expect(piEventTypes).toContain('agent_end');
    expect(seenMessages).toHaveLength(2);
    expect(seenMessages[1].some(m => m.role === 'user' && m.content?.includes('改住金鸡湖附近'))).toBe(true);
  });
});
