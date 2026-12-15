import { bookingOptionSchema, emptyDraft, localDate, type SavedTrip, type TravelPlan } from './types';
import { checkPlan, tripDates } from './validation';

export function demoTrip(): SavedTrip {
  const start = new Date();
  start.setDate(start.getDate() + ((5 - start.getDay() + 7) % 7 || 7));
  const end = new Date(start); end.setDate(end.getDate() + 2);
  const draft = { ...emptyDraft(), travelers: 2, companions: '两人同行', budgetType: 'person' as const, hotel: '舒适型', origin: '上海', destination: '杭州', startDate: localDate(start), endDate: localDate(end), budget: 1800,
    interests: ['自然风光', '当地美食', '历史人文'], pace: 'relaxed' as const,
    description: '两个人从上海出发，去杭州玩三天，人均 1800 元，喜欢西湖、美食和逛老街，希望轻松一点。' };
  const dates = tripDates(draft);
  const item = (start: string, end: string, title: string, category: 'transport' | 'sight' | 'meal' | 'rest' | 'hotel', description: string, location: string, transport: string, cost: number) => ({ start, end, title, category, description, location, transport, cost, sourceIds: [] });
  const plan: TravelPlan = {
    title: '杭州三日', summary: '住在西湖东侧，三天游览西湖、龙井和南宋御街。每天留出休息时间。',
    days: [
      { date: dates[0], theme: '抵达杭州，西湖散步', items: [
        item('09:00', '11:00', '从上海出发，抵达杭州', 'transport', '示例预留两小时覆盖前往车站、候车和铁路出行。具体班次、耗时与票价请在 12306 查询。', '上海 → 杭州', '铁路出行，预留进站时间', 200),
        item('11:00', '12:00', '前往住宿区域，寄存行李', 'hotel', '优先考虑西湖东侧、地铁站附近的住宿，先确认寄存及入住时间。', '龙翔桥一带', '地铁或打车，估算 1 小时', 40),
        item('12:00', '13:00', '用一顿杭帮菜开启旅程', 'meal', '在住宿周边选择杭帮菜馆，根据口味点菜，热门店排队较长时选择附近备选。', '湖滨商圈', '步行，结合实际位置', 140),
        item('13:30', '16:00', '沿着湖边，慢慢走', 'sight', '湖滨至北山街择段散步，随时在长椅休息。游船属于可选付费项目，现场核实开放情况。', '西湖湖滨', '步行，量力缩短路线', 0),
        item('16:00', '17:30', '回酒店休息，留白一会儿', 'rest', '办理入住、休息。不要为了打卡把第一天排满。', '住宿处', '按酒店位置接驳', 0),
        item('18:00', '19:30', '晚餐与湖畔夜色', 'meal', '晚餐后在附近短距离散步，下雨时改为商圈室内活动。', '湖滨一带', '步行', 120),
      ] },
      { date: dates[1], theme: '龙井茶园与河坊街', items: [
        item('09:00', '10:00', '早餐后，出发去茶园', 'transport', '避开过早起床，结合路况选择公交或打车。实际交通时间需地图核实。', '住宿处 → 龙井一带', '公交或打车，预留 1 小时', 60),
        item('10:00', '12:00', '茶园散步，找一家茶馆', 'sight', '选择对外开放的步道和茶馆，消费前确认价格。下雨或路滑时改为室内茶文化体验。', '龙井茶园周边', '短距离步行', 120),
        item('12:00', '13:00', '在山间吃一顿午饭', 'meal', '选择明码标价的餐厅，不必追逐热门店。', '龙井周边', '步行', 140),
        item('13:00', '14:00', '返回城区', 'transport', '预留等车和拥堵时间，抵达后可直接回酒店。', '龙井 → 城区', '公交或打车', 60),
        item('14:00', '16:30', '自由时间：书店、咖啡或午睡', 'rest', '把下午留给当天的心情，雨天尤其适合安排室内活动。', '住宿处及附近', '按实际位置', 60),
        item('17:00', '19:00', '晚饭后逛逛老街', 'meal', '选择河坊街一带就餐与散步，商业街消费按个人喜好决定。', '河坊街周边', '地铁或打车，预留接驳', 140),
      ] },
      { date: dates[2], theme: '南宋御街，午后返程', items: [
        item('09:00', '10:00', '早餐与收拾行李', 'meal', '核实退房时间，将行李寄存酒店。', '住宿处', '步行', 60),
        item('10:00', '12:00', '老街随走，买一点伴手礼', 'sight', '选择离住宿较近的街区，购物费用不计入本示例预算。', '南宋御街周边', '地铁或步行', 0),
        item('12:00', '13:00', '最后一顿杭帮味道', 'meal', '提前吃饭，给取行李和前往车站留出时间。', '住宿周边', '按实际位置', 100),
        item('13:00', '14:30', '取行李，前往车站', 'transport', '包含取行李、接驳与候车余量。', '酒店 → 出发车站', '地铁或打车', 20),
        item('14:30', '17:30', '返程上海，回到家', 'transport', '示例安排包含铁路返程和市内回家接驳，具体时间以车票与实际住址为准。', '杭州 → 上海 → 家', '铁路与市内交通', 200),
      ] },
    ],
    budget: [ { category: '往返交通', amount: 400, note: '2 人参考总额，具体车次待查询' }, { category: '住宿', amount: 880, note: '1 间房 × 2 晚，参考 ¥440/晚' }, { category: '餐饮', amount: 800, note: '2 人全程估算，含茶饮' }, { category: '游玩体验', amount: 240, note: '茶饮、可选体验预留' }, { category: '市内交通', amount: 240, note: '地铁与打车参考总额' }, { category: '机动费用', amount: 300, note: '购物另计，保留弹性' } ],
    stay: { area: '西湖东侧 · 龙翔桥 / 湖滨一带', reason: '兼顾西湖散步、餐饮和地铁接驳，减少换酒店与搬运行李。订房时优先查看实际位置、近期评价和退改条款。', nightlyBudget: 440, nights: 2 },
    budgetActions: [], bookings: [
      { id: 'demo-train', title: '上海 ⇄ 杭州往返车票', category: 'transport', priority: 'high', strategy: '先核实往返班次与车站。将到站后的接驳计入时间，再确定其他预订。', when: '查询对应日期的起售与预售规则后安排', channel: '铁路 12306', url: 'https://www.12306.cn/', alternative: '比较相邻车站和时段，必要时缩短末日活动。', sourceIds: [], options: [] },
      { id: 'demo-hotel', title: '西湖东侧，两晚住宿', category: 'hotel', priority: 'high', strategy: '比较实际位置、含税总价与取消截止时间。日期未完全确定时优先考虑可取消房型。', when: '确定主要交通安排后比较房源', channel: '酒店官方渠道或预订平台', url: '', alternative: '扩大到附近地铁沿线，重新核算接驳时间。', sourceIds: [], options: [] },
      { id: 'demo-ticket', title: '可选游船与茶园体验', category: 'ticket', priority: 'low', strategy: '先确认营业、预约和价格规则；户外活动结合临近天气决定。', when: '临近出发查询官方公告', channel: '运营方官方渠道', url: '', alternative: '雨天改为书店、茶馆等室内活动。', sourceIds: [], options: [] },
    ],
    packing: ['舒适防滑的步行鞋', '适合当季的分层衣物', '轻便雨伞', '身份证件与充电器', '水杯与随身常用物品'],
    tips: ['本方案是产品体验示例，没有查询实时天气、班次、房价或景区规则。', '远期天气无法精确预测，请在出发前查看短期预报，再调整衣物和户外活动。', '预算按 2 人全程计算，购物另计；所有费用均为示例估算。', '每天下午保留休息时间，路线可根据实际住宿地址缩短。'],
  };
  const hotel = plan.bookings.find(booking => booking.id === 'demo-hotel')!;
  hotel.title = '湖滨地铁旁 · 舒适住宿（示例）'; hotel.channel = '携程';
  hotel.options = [bookingOptionSchema.parse({ name: '舒适双床房', price: 440, priceType: 'estimate', priceBasis: 'room_night', selected: true, detail: '示例房型，用于体验住宿比较。没有读取实际携程房源。', appliesTo: '1间×2晚，全部为示例估算', cancellation: '示例：可取消房型，具体截止时间需在携程确认。', comparison: { area: '西湖东侧 · 湖滨（示例）', commute: '湖边与地铁均可步行到达（示例）', breakfast: 'extra', cancellationType: 'free', highlights: ['靠近游玩区域', '地铁接驳方便'], tradeoffs: ['早餐另付'] } })];
  plan.bookings.push({ ...structuredClone(hotel), id: 'demo-hotel-value', title: '地铁沿线 · 经济住宿（示例）', options: [bookingOptionSchema.parse({ name: '标准大床房', price: 320, priceType: 'estimate', priceBasis: 'room_night', detail: '示例房型，用于比较价格与通勤取舍。', appliesTo: '1间×2晚，全部为示例估算', cancellation: '示例：取消存在时间限制，实际条件待核对。', comparison: { area: '地铁沿线（示例）', commute: '到湖滨需乘坐地铁（示例）', breakfast: 'unknown', cancellationType: 'limited', highlights: ['住宿费用更低'], tradeoffs: ['需要更多通勤'] } })] }, { ...structuredClone(hotel), id: 'demo-hotel-comfort', title: '湖畔街区 · 品质住宿（示例）', options: [bookingOptionSchema.parse({ name: '品质双床房 · 双早', price: 560, priceType: 'estimate', priceBasis: 'room_night', detail: '示例房型，用于比较含早餐与位置。', appliesTo: '1间×2晚，全部为示例估算', cancellation: '示例：可取消，实际截止条件需在携程确认。', comparison: { area: '西湖周边（示例）', commute: '主要游玩区步行可达（示例）', breakfast: 'included', cancellationType: 'free', highlights: ['含双人早餐', '减少每日接驳'], tradeoffs: ['房费较高'] } })] });
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), draft, plan, sources: [], checks: checkPlan(plan, draft), createdAt: now, updatedAt: now, kind: 'demo', bookedIds: [] };
}
