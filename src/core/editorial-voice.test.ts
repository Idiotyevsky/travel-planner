import { describe, expect, it } from 'vitest';
import {
  buildEditorialPolishSystemPrompt,
  buildEditorialVoicePrompt,
  buildRouteGuideStyleRule,
  EDITORIAL_STYLES,
  resolveEditorialStyle,
} from './editorial-voice';

describe('editorial-voice style presets', () => {
  it('defaults unknown or empty values to literary and supports all five styles', () => {
    expect(resolveEditorialStyle(undefined)).toBe('literary');
    expect(resolveEditorialStyle('unknown')).toBe('literary');
    for (const preset of EDITORIAL_STYLES) {
      expect(resolveEditorialStyle(preset.id)).toBe(preset.id);
    }
  });

  it('builds distinct prompts per style and appends optional user note cleanly', () => {
    const modern = buildEditorialPolishSystemPrompt('modern', '不要用感叹号');
    expect(modern).toContain('【现代简约】');
    expect(modern).toContain('避免古风词藻');
    expect(modern).toContain('不要用感叹号');

    const warm = buildEditorialVoicePrompt('warm');
    expect(warm).toContain('【热情开朗】');
    expect(warm).not.toContain('用户补充文风偏好');

    const routeRule = buildRouteGuideStyleRule('practical', '突出地铁换乘');
    expect(routeRule).toContain('【干练实用】');
    expect(routeRule).toContain('突出地铁换乘');
  });
});
