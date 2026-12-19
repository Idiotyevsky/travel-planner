import { describe, expect, it } from 'vitest';
import {
  AssistantBrowserController,
  isBlockedAssistantActionLabel,
  isBlockedAssistantUrl,
} from './assistant-browser';
import { sanitizeWellFormedValue } from '../platform/bridge';

describe('assistant-browser', () => {
  it('enforces hard security boundaries on payment, order, and account URLs and click labels', () => {
    expect(isBlockedAssistantUrl('https://pay.ctrip.com/checkout')).toBe(true);
    expect(isBlockedAssistantUrl('https://hotels.ctrip.com/order/9988')).toBe(true);
    expect(isBlockedAssistantUrl('https://my.ctrip.com/home/myinfo.aspx')).toBe(true);
    expect(isBlockedAssistantUrl('https://hotels.ctrip.com/hotels/123456.html?checkin=2026-12-20')).toBe(false);
    expect(isBlockedAssistantUrl('https://kyfw.12306.cn/otn/leftTicket/init')).toBe(false);

    expect(isBlockedAssistantActionLabel('立即支付 ¥328')).toBe(true);
    expect(isBlockedAssistantActionLabel('提交订单')).toBe(true);
    expect(isBlockedAssistantActionLabel('取消订单')).toBe(true);
    expect(isBlockedAssistantActionLabel('退出登录')).toBe(true);
    expect(isBlockedAssistantActionLabel('筛选：免费取消')).toBe(false);
    expect(isBlockedAssistantActionLabel('展开全部房型')).toBe(false);
  });

  it('pauses cleanly on human takeover and resumes execution when user clicks continue', async () => {
    const controller = new AssistantBrowserController();
    controller.startSession({
      taskTitle: '正在核实泉州的住宿报价',
      taskSubtitle: '2026-12-20 入住 · 4晚 · 2人 · 1间',
      total: 3,
    });
    expect(controller.getSnapshot().mode).toBe('background');

    await controller.requestTakeover('携程需要安全验证');
    expect(controller.getSnapshot().mode).toBe('takeover');
    expect(controller.getSnapshot().windowVisible).toBe(true);

    let resumed = false;
    const waiting = controller.waitIfPaused().then(() => {
      resumed = true;
    });

    await Promise.resolve();
    expect(resumed).toBe(false);

    await controller.resume();
    await waiting;
    expect(resumed).toBe(true);
    expect(controller.getSnapshot().mode).toBe('observe');

    controller.finishSession();
    expect(controller.getSnapshot().active).toBe(false);
  });

  it('aborts waiting takeover immediately when stopped', async () => {
    const controller = new AssistantBrowserController();
    controller.startSession({
      taskTitle: '正在核实酒店',
      taskSubtitle: '1晚',
      total: 1,
    });
    controller.pause();
    const waitPromise = controller.waitIfPaused();
    await controller.stop();
    await expect(waitPromise).rejects.toThrow('已取消调查');
    expect(controller.getSnapshot().active).toBe(false);
  });

  it('repairs lone UTF-16 surrogates created by slicing emoji strings before Tauri IPC JSON serialization', () => {
    const broken = '酒店点评很不错🏨'.slice(0, 8); // splits 🏨 (\uD83C\uDFE8) leaving lone \uD83C
    expect(JSON.stringify(broken)).toContain('\\ud83c');
    const cleaned = sanitizeWellFormedValue({ nested: [{ content: broken }] });
    const serialized = JSON.stringify(cleaned);
    expect(serialized).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
    expect(cleaned.nested[0].content).toBe('酒店点评很不错\uFFFD');
  });
});
