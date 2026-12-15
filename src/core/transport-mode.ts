import type { ActivityTransportMode, RouteMode, SavedTrip, TransportService, TravelPlan } from './types';

type Activity = TravelPlan['days'][number]['items'][number];
export const transportModeLabels: Record<ActivityTransportMode, string> = {
  rail: '铁路', air: '航班', coach: '公路客运', ferry: '客运轮渡', shuttle: '景区摆渡', special_bus: '旅游专线',
  driving: '驾车', walking: '步行', transit: '公交 / 地铁',
};

export function isScheduledTransport(mode?: ActivityTransportMode): mode is TransportService['mode'] {
  return mode === 'rail' || mode === 'air' || mode === 'coach' || mode === 'ferry';
}

export function isRoadReference(mode?: ActivityTransportMode) {
  return mode === 'shuttle' || mode === 'special_bus';
}

export function roadTransportMode(text: string): RouteMode | undefined {
  if (/公交|地铁|公共交通/.test(text)) return 'transit';
  if (/出租|打车|网约车|自驾|驾车|包车/.test(text)) return 'driving';
  if (/步行|徒步|步道/.test(text)) return 'walking';
}

export function inferredTransportMode(text: string): ActivityTransportMode | undefined {
  if (/高铁(?!站)|动车(?!站)|火车(?!站)|列车|铁路|硬卧|软卧|普速/.test(text)) return 'rail';
  if (/航班|飞机|夜航/.test(text)) return 'air';
  if (/公路客运|长途客运|长途汽车|客运大巴|长途大巴|客运班车/.test(text)) return 'coach';
  if (/轮渡|渡轮|客轮|客船/.test(text)) return 'ferry';
  if (/旅游专线|直通车/.test(text)) return 'special_bus';
  if (/摆渡|景区接驳/.test(text)) return 'shuttle';
  return roadTransportMode(text);
}

export function linkedTransportOption(trip: { plan: Pick<TravelPlan, 'bookings'> }, item: Activity) {
  if (item.category !== 'transport' || !item.bookingId) return;
  const matches = trip.plan.bookings.filter(booking => booking.id === item.bookingId && booking.category === 'transport');
  if (matches.length !== 1) return;
  const options = matches[0].options;
  if (item.optionIndex !== undefined) return options[item.optionIndex];
  const selected = options.filter(option => option.selected);
  return selected.length === 1 ? selected[0] : undefined;
}

export function activityTransportMode(item: Activity, trip?: SavedTrip) {
  if (item.category !== 'transport') return;
  return (trip && linkedTransportOption(trip, item)?.transportService?.mode) || item.transportMode || inferredTransportMode(`${item.title} ${item.transport}`);
}
