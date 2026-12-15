import { expect, it } from 'vitest';
import { traceProjection } from '../components/RouteTrace';
import { groupMapPins } from './map-pins';
it('底图失败时仍按真实轨迹投影，保留道路拐点和南北方向', () => {
  const path: [number, number][] = [[116.4, 39.9], [116.401, 39.901], [116.403, 39.9]];
  const project = traceProjection([{ kind: 'driving', name: '真实道路', path }], []);
  expect(project(path[1])[1]).toBeLessThan(project(path[0])[1]);
  expect(project(path[0])[1]).toBeCloseTo(project(path[2])[1]);
  expect(project(path[0])[0]).toBeLessThan(project(path[2])[0]);
});
it('酒店往返共用一个物理标记并显示各次序号，原有路线节点不变', () => {
  const place = { id: 'hotel', name: '旅舍', longitude: 113.3, latitude: 40.1, address: '', provider: 'amap' as const, coordinateSystem: 'gcj02' as const };
  const markers = [{ key: 'hotel-1', name: '旅舍', order: 2, place }, { key: 'hotel-2', name: '旅舍', order: 4, place }];
  const pins = groupMapPins(markers);
  expect(pins).toHaveLength(1); expect(pins[0].orders).toEqual([2, 4]); expect(markers).toHaveLength(2); expect(pins[0].place).toBe(place);
});
