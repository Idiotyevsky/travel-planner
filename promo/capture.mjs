import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './tools/node_modules/playwright-core/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const CAPTURES_DIR = path.join(__dirname, 'captures');
fs.mkdirSync(CAPTURES_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
};

function isoDaysFromNow(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildShowcaseTrips() {
  const now = new Date().toISOString();
  const d1 = isoDaysFromNow(5);
  const d2 = isoDaysFromNow(6);
  const d3 = isoDaysFromNow(7);

  const chengduTrip = {
    schemaVersion: 3,
    id: 'promo-chengdu-01',
    kind: 'ai',
    status: 'complete',
    createdAt: now,
    updatedAt: now,
    bookedIds: ['cd-train-go', 'cd-hotel-1'],
    packedItems: ['身份证与充电宝', '轻便防风外套'],
    draft: {
      origin: '南京',
      destination: '成都',
      waypoints: [],
      startDate: d1,
      endDate: d3,
      startTime: '09:30',
      endTime: '22:00',
      travelers: 2,
      companions: '伴侣两人',
      budget: 2600,
      budgetType: 'person',
      includeTransport: true,
      transport: '高铁优先',
      hotel: '舒适设计型',
      diet: '偏爱地道川菜小馆，微辣即可',
      mustVisit: '杜甫草堂博物馆、四川博物院、文殊院',
      notes: '每天 9:30 后出门，下午留足茶馆与老街漫步时间',
      pace: 'relaxed',
      interests: ['历史人文', '当地美食', '慢节奏街巷'],
      description: '从南京去成都慢游三天，想去杜甫草堂、四川博物院和文殊院，找地道川菜，不要早起赶路。',
    },
    sources: [
      {
        id: 'src-weather-cd',
        title: '成都三日天气预报',
        url: 'https://open-meteo.com/',
        excerpt: '成都近三日以多云与晴间多云为主，白天气温 14～16°C，早晚偏凉。',
        queriedAt: now,
        kind: 'weather',
        state: 'read',
        weatherForecast: {
          city: '成都',
          adcode: '510100',
          issuedAt: now,
          provider: 'open_meteo',
          days: [
            { date: d1, day: '晴间多云', night: '多云', dayTemp: 15, nightTemp: 7, rainChance: 10 },
            { date: d2, day: '多云', night: '晴', dayTemp: 16, nightTemp: 8, rainChance: 15 },
            { date: d3, day: '晴', night: '多云', dayTemp: 17, nightTemp: 8, rainChance: 5 },
          ],
        },
      },
    ],
    checks: [],
    plan: {
      title: '草堂问诗 · 蓉城三日慢行',
      summary: '宿宽窄巷子与人民公园之间，一日浣花溪畔访草堂与博物院，一日文殊院清茶素斋与老厂房光影，留足街巷散步与茶馆发呆的时间。',
      days: [
        {
          date: d1,
          theme: '浣花草堂 · 博物院与锦里暮色',
          items: [
            {
              start: '09:30',
              end: '11:45',
              title: '杜甫草堂博物馆',
              category: 'sight',
              description: '沿红墙竹影走过茅屋故居、工部祠与盆景园，上午游客尚少，光影落在青瓦竹林间最为清幽。',
              location: '杜甫草堂',
              transport: '从酒店乘地铁 4 号线至草堂北路站，步行约 9 分钟',
              cost: 100,
              sourceIds: [],
            },
            {
              start: '12:00',
              end: '13:15',
              title: '午餐 · 陈麻婆豆腐（青华路老店）',
              category: 'meal',
              description: '出草堂南门步行即达，招牌麻婆豆腐配蒜泥白肉与钟水饺，两人点两菜一汤正好。',
              location: '陈麻婆豆腐老店',
              transport: '从杜甫草堂南门步行 6 分钟',
              cost: 132,
              sourceIds: [],
            },
            {
              start: '13:45',
              end: '16:15',
              title: '四川博物院',
              category: 'sight',
              description: '紧邻浣花溪公园，重点看汉代画像砖石刻、巴蜀青铜器与张大千敦煌临摹书画馆，需提前免费预约。',
              location: '四川博物院',
              transport: '沿浣花溪林荫道步行 8 分钟',
              cost: 0,
              sourceIds: [],
            },
            {
              start: '16:40',
              end: '18:00',
              title: '人民公园鹤鸣茶社小坐',
              category: 'rest',
              description: '在百年露天茶园点两杯碧潭飘雪盖碗茶，晒太阳听竹椅摇晃，把傍晚前的时间留给发呆。',
              location: '人民公园 · 鹤鸣茶社',
              transport: '打车约 14 分钟 · 预计 ¥15',
              cost: 48,
              sourceIds: [],
            },
            {
              start: '18:30',
              end: '20:15',
              title: '晚餐 · 魁星楼街地道川菜小馆',
              category: 'meal',
              description: '本地人常去的宽窄后街美食巷，尝干拌冒菜、糖油果子与回锅肉，饭后沿老街散步回酒店。',
              location: '魁星楼街',
              transport: '步行 11 分钟',
              cost: 156,
              sourceIds: [],
            },
          ],
        },
        {
          date: d2,
          theme: '禅院素斋 · 东郊老厂房光影',
          items: [
            {
              start: '09:30',
              end: '11:30',
              title: '文殊院',
              category: 'sight',
              description: '成都香火最静雅的千年禅林，可免费请清香、漫步五重木构院落，绕红墙留影。',
              location: '文殊院',
              transport: '地铁 1 号线文殊院站步行 5 分钟',
              cost: 0,
              sourceIds: [],
            },
            {
              start: '11:45',
              end: '13:00',
              title: '午餐 · 香园素斋与盖碗茶',
              category: 'meal',
              description: '就在文殊院禅园内，豆花素面清鲜爽口，顺手在洞子口买一盒宫廷椒盐桃酥。',
              location: '文殊院香园内',
              transport: '院内步行 3 分钟',
              cost: 96,
              sourceIds: [],
            },
            {
              start: '14:00',
              end: '16:45',
              title: '东郊记忆工业园区',
              category: 'sight',
              description: '上世纪红砖厂房改建的文艺园区，逛独立书店、黑胶唱片铺与成都字墙，午后斜阳很出片。',
              location: '东郊记忆',
              transport: '地铁 8 号线东郊记忆站直达 · 约 28 分钟',
              cost: 0,
              sourceIds: [],
            },
            {
              start: '18:00',
              end: '20:00',
              title: '晚餐 · 望平街滨河老火锅',
              category: 'meal',
              description: '沿府南河慢行至望平街，点微辣牛油锅配冰粉，晚风里看河畔灯火。',
              location: '望平街',
              transport: '打车 12 分钟 · 预计 ¥14',
              cost: 188,
              sourceIds: [],
            },
          ],
        },
        {
          date: d3,
          theme: '玉林菜市烟火 · 午后高铁返程',
          items: [
            {
              start: '09:30',
              end: '11:30',
              title: '玉林西路与综合市场慢逛',
              category: 'sight',
              description: '清晨钻进老社区菜市，买一份蛋烘糕配手冲咖啡，在梧桐树下的独立小店挑几张明信片。',
              location: '玉林西路',
              transport: '打车约 16 分钟',
              cost: 42,
              sourceIds: [],
            },
            {
              start: '12:00',
              end: '13:15',
              title: '午餐 · 玉林地道担担面与红油抄手',
              category: 'meal',
              description: '收尾一顿舒坦的成都风味，不赶时间，饭后回酒店取行李。',
              location: '武侯区玉林东路',
              transport: '步行 6 分钟',
              cost: 76,
              sourceIds: [],
            },
            {
              start: '14:20',
              end: '15:10',
              title: '前往成都东站候车',
              category: 'transport',
              description: '乘地铁 2 号线直达成都东站，预留 45 分钟安检进站。',
              location: '酒店 → 成都东站',
              transport: '地铁 2 号线约 35 分钟',
              cost: 12,
              sourceIds: [],
            },
            {
              start: '15:32',
              end: '23:18',
              title: '乘高铁返程南京南站',
              category: 'transport',
              description: '搭乘复兴号 G2224 次二等座北归，一路安稳回程。',
              location: '成都东站 → 南京南站',
              transport: '高速铁路 · 7 小时 46 分',
              cost: 1126,
              sourceIds: [],
            },
          ],
        },
      ],
      budget: [
        { category: '往返交通', amount: 2252, note: '两人往返二等座，去程与返程高铁合计' },
        { category: '住宿', amount: 796, note: '宽窄巷子旁精品设计酒店 · 2 晚含双早' },
        { category: '餐饮', amount: 738, note: '两人三日地道川菜、茶馆与小吃估算' },
        { category: '景区门票', amount: 100, note: '杜甫草堂两人门票；四川博物院与文殊院免费' },
        { category: '市内交通', amount: 110, note: '地铁与短途打车合计' },
        { category: '机动预留', amount: 200, note: '咖啡、伴手礼与行程弹性预留' },
      ],
      stay: {
        area: '宽窄巷子 · 人民公园地铁口一带',
        reason: '步行可达人民公园与宽窄后街，地铁 2/4 号线直通杜甫草堂与成都东站，两晚连住省去搬运行李。',
        nightlyBudget: 398,
        nights: 2,
      },
      budgetActions: [],
      bookings: [
        {
          id: 'cd-train-go',
          title: '南京南 ⇄ 成都东往返高铁',
          category: 'transport',
          priority: 'high',
          strategy: '优先选择上午出发、傍晚前抵达的直达班次，避免过早赶车。',
          when: '提前 15 天开售即可锁定靠窗座位',
          channel: '铁路 12306',
          url: 'https://www.12306.cn/',
          alternative: '若直达二等座售罄，可在武汉或西安北同站换乘。',
          sourceIds: [],
          options: [
            {
              name: 'G2224 · 二等座（直达）',
              price: 563,
              priceType: 'page',
              priceBasis: 'person',
              selected: true,
              detail: '南京南 ⇄ 成都东直达动车，车程约 7 小时 46 分。',
              appliesTo: '2 人往返合计 ¥2,252',
              cancellation: '开车前 8 天以上免费退票',
            },
          ],
        },
        {
          id: 'cd-hotel-1',
          title: '成都浣花隐居设计酒店（宽窄巷子店）',
          category: 'hotel',
          priority: 'high',
          strategy: '优选含双早、静谧内院房型，入住前 1 天 18:00 前可免费取消。',
          when: '行程确认后即可锁房',
          channel: '携程',
          url: 'https://hotels.ctrip.com/',
          alternative: '备选：人民公园旁亚朵轻居（¥358/晚）',
          sourceIds: [],
          options: [
            {
              name: '静谧庭院大床房 · 含双早',
              price: 398,
              priceType: 'page',
              priceBasis: 'room_night',
              selected: true,
              detail: '32㎡ 背街朝院安静房型，距人民公园地铁站步行 4 分钟。',
              appliesTo: '1 间 × 2 晚 · 共 ¥796',
              cancellation: '入住前一日 18:00 前免费取消',
              comparison: {
                area: '宽窄巷子 · 人民公园片区',
                commute: '地铁 4 分钟，去草堂 20 分钟直达',
                breakfast: 'included',
                cancellationType: 'free',
                highlights: ['背街庭院极安静', '含现煮川味早餐', '步行达人民公园'],
                tradeoffs: ['周末房态较紧张，建议提前 5 天预订'],
              },
            },
          ],
        },
        {
          id: 'cd-ticket-museum',
          title: '四川博物院免费实名预约',
          category: 'ticket',
          priority: 'medium',
          strategy: '提前 3–7 天在官方公众号预约下午场次，刷身份证入馆。',
          when: '出发前 5 天预约',
          channel: '四川博物院官方公众号',
          url: 'https://www.scmuseum.cn/',
          alternative: '若约满可改逛邻近的浣花溪公园与成都博物馆。',
          sourceIds: [],
          options: [],
        },
      ],
      packing: ['身份证与充电宝', '轻便防风外套', '舒适步行运动鞋', '晴雨两用折叠伞', '保温水杯与常用肠胃药'],
      tips: [
        '杜甫草堂与四川博物院步行仅 8 分钟，建议连排并避开周一闭馆日。',
        '成都冬春早晚温差约 8°C，洋葱式叠穿最舒适。',
      ],
    },
  };

  const quanzhouTrip = {
    ...structuredClone(chengduTrip),
    id: 'promo-quanzhou-02',
    draft: {
      ...chengduTrip.draft,
      destination: '泉州',
      startDate: isoDaysFromNow(0),
      endDate: isoDaysFromNow(2),
      description: '半城烟火半城仙，西街开元寺与蟳埔海岸三日慢行。',
    },
    plan: {
      ...chengduTrip.plan,
      title: '刺桐烟火 · 泉州三日海风录',
      summary: '宿西街古厝旁，白日走开元寺东西塔、清净寺与关岳庙，午后赴蟳埔渔村看海落日，夜晚寻一碗滚烫面线糊。',
      budget: [
        { category: '往返交通', amount: 1420, note: '两人往返高铁' },
        { category: '住宿', amount: 640, note: '西街古厝民宿 2 晚' },
        { category: '餐饮', amount: 520, note: '闽南古早味与海鲜排档' },
        { category: '市内交通', amount: 90, note: '小白公交与短途打车' },
      ],
    },
  };

  const daliTrip = {
    ...structuredClone(chengduTrip),
    id: 'promo-dali-03',
    draft: {
      ...chengduTrip.draft,
      destination: '大理 · 沙溪',
      startDate: isoDaysFromNow(-24),
      endDate: isoDaysFromNow(-20),
      description: '洱海骑行与茶马古道沙溪古镇五日慢游。',
    },
    plan: {
      ...chengduTrip.plan,
      title: '苍山溪风 · 大理沙溪五日游',
      summary: '避开喧闹主街，清晨沿洱海生态廊道骑行，转入沙溪古镇听黑潓江流水，在先锋白族书局读半日闲书。',
      budget: [
        { category: '往返交通', amount: 3180, note: '往返航班与接驳' },
        { category: '住宿', amount: 1680, note: '海西与沙溪四晚精品民宿' },
        { category: '餐饮', amount: 980, note: '白族菌菇火锅与古镇咖啡' },
      ],
    },
  };

  return [chengduTrip, quanzhouTrip, daliTrip];
}

function buildSeedLocalStorage() {
  const now = new Date().toISOString();
  const visitedCities = [
    { name: '南京', province: '江苏', visitTime: '常住出发地', visitCount: 12, spots: ['玄武湖', '先锋书店', '颐和路'], note: '梧桐树影下的日常故乡' },
    { name: '苏州', province: '江苏', visitTime: '2025 年秋', visitCount: 4, spots: ['沧浪亭', '平江路', '苏博西馆'], note: '清晨无人的园林最动人' },
    { name: '扬州', province: '江苏', visitTime: '2025 年春', visitCount: 2, spots: ['个园', '瘦西湖', '皮市街'], note: '一顿早茶可以从八点吃到十点' },
    { name: '杭州', province: '浙江', visitTime: '2025 年春', visitCount: 5, spots: ['浴鹄湾', '法喜寺', '满觉陇'], note: '雨后西湖群山云雾如画' },
    { name: '绍兴', province: '浙江', visitTime: '2024 年冬', visitCount: 2, spots: ['书圣故里', '仓桥直街'], note: '黄酒温热，乌篷船慢慢摇' },
    { name: '舟山', province: '浙江', visitTime: '2024 年夏', visitCount: 1, spots: ['东极岛', '朱家尖'], note: '蓝色海风与灯塔日落' },
    { name: '上海', province: '上海', visitTime: '2025 年冬', visitCount: 6, spots: ['武康路', '浦东美术馆', '思南公馆'] },
    { name: '泉州', province: '福建', visitTime: '2025 年秋', visitCount: 2, spots: ['开元寺', '西街', '梧林古村'], note: '半城烟火半城仙，还会再去' },
    { name: '厦门', province: '福建', visitTime: '2023 年秋', visitCount: 2, spots: ['鼓浪屿', '沙坡尾'] },
    { name: '景德镇', province: '江西', visitTime: '2024 年秋', visitCount: 1, spots: ['御窑博物馆', '陶溪川', '三宝村'], note: '在瓷器市集逛到天黑' },
    { name: '黄山', province: '安徽', visitTime: '2024 年春', visitCount: 1, spots: ['宏村', '碧山书局', '西溪南'] },
    { name: '北京', province: '北京', visitTime: '2024 年秋', visitCount: 3, spots: ['故宫', '颐和园', '五道营胡同'] },
    { name: '西安', province: '陕西', visitTime: '2023 年春', visitCount: 1, spots: ['陕历博', '城墙骑行', '碑林'] },
    { name: '成都', province: '四川', visitTime: '2025 年春', visitCount: 2, spots: ['杜甫草堂', '人民公园', '玉林'] },
    { name: '大理', province: '云南', visitTime: '2025 年夏', visitCount: 2, spots: ['沙溪古镇', '喜洲', '龙龛码头'], note: '风吹麦浪与苍山云海' },
    { name: '昆明', province: '云南', visitTime: '2025 年夏', visitCount: 1, spots: ['翠湖', '斗南花市'] },
    { name: '青岛', province: '山东', visitTime: '2024 年夏', visitCount: 2, spots: ['八大关', '大学路', '小麦岛'], note: '红瓦绿树与海边日落' },
    { name: '重庆', province: '重庆', visitTime: '2024 年冬', visitCount: 1, spots: ['山城步道', '下浩里', '鹅岭'] },
    { name: '桂林', province: '广西', visitTime: '2023 年夏', visitCount: 1, spots: ['遇龙河', '兴坪古镇'] },
  ];

  const wantCities = [
    { name: '松阳', province: '浙江', note: '悬崖上的古村与云海茶田' },
    { name: '霞浦', province: '福建', note: '想去拍滩涂日落与海岛公路' },
    { name: '伊犁', province: '新疆', note: '夏天的草原与赛里木湖' },
    { name: '敦煌', province: '甘肃', note: '莫高窟与大漠星空' },
  ];

  const footprints = {
    version: 1,
    policy: 'explore',
    entries: [
      ...visitedCities.map((c, idx) => ({
        id: `fp-v-${idx + 1}`,
        name: c.name,
        province: c.province,
        status: 'visited',
        revisit: idx % 3 === 0,
        visitTime: c.visitTime,
        visitCount: c.visitCount,
        spots: c.spots || [],
        note: c.note,
        createdAt: now,
        updatedAt: now,
      })),
      ...wantCities.map((c, idx) => ({
        id: `fp-w-${idx + 1}`,
        name: c.name,
        province: c.province,
        status: 'want',
        spots: [],
        note: c.note,
        createdAt: now,
        updatedAt: now,
      })),
    ],
    recentRecommendations: [],
    dismissedTripIds: [],
  };

  const memory = {
    mode: 'auto',
    remember: true,
    preferredStyle: 'empathy',
    customCounselorNote: '',
    profile: {
      homeCity: '南京',
      identity: '职场上班族',
      usualCompanion: '伴侣两人',
      bio: '偏爱慢节奏小城、地道菜市与老街茶馆，不想早起赶景点。',
    },
    traits: [
      { id: 't1', category: 'pace', key: 'pace.density', text: '每天安排 2～3 个主景即可，午后留空', tier: 'preference', source: 'auto', savedAt: now },
      { id: 't2', category: 'pace', key: 'pace.startTime', text: '不喜欢早起，上午 9:30 后再出门', tier: 'hard', source: 'manual', savedAt: now },
      { id: 't3', category: 'stay', key: 'stay.quiet', text: '住宿偏爱安静庭院或背街设计酒店', tier: 'preference', source: 'auto', savedAt: now },
      { id: 't4', category: 'food', key: 'food.local', text: '爱逛当地菜市和居民常去的苍蝇小馆', tier: 'preference', source: 'auto', savedAt: now },
      { id: 't5', category: 'dealbreaker', key: 'attraction.crowds', text: '避开过度商业化的纯网红打卡街', tier: 'hard', source: 'manual', savedAt: now },
    ],
    updatedAt: now,
  };

  const counselSessions = [
    {
      id: 'promo-session-1',
      title: '想找一处冬末暖阳小城放空三天',
      style: 'empathy',
      createdAt: now,
      updatedAt: now,
      intent: { origin: '南京', days: 3, travelers: 2 },
      insights: ['想要温暖阳光与安静老街', '避开人挤人的大景点', '希望高铁直达不折腾'],
      gentlePrompts: ['帮我细看松阳的古村住哪片', '泉州三天怎么走最顺路？'],
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: '最近有点累，想下周末从南京出发找个不赶路的小城待三天，最好有老街烟火气，能喝茶晒太阳，也不用太早起。',
          createdAt: now,
        },
        {
          id: 'm2',
          role: 'assistant',
          content: '听起来你现在最需要的不是「打卡清单」，而是一座能把脚步慢下来、推开窗就有光影与烟火的小城。结合你从南京出发、偏爱老街茶馆与睡到自然醒的习惯，我为你挑了三处气质各有温柔的地方：',
          createdAt: now,
          changes: [
            {
              trait: memory.traits[0],
              status: 'saved',
            },
          ],
          proposals: [
            {
              city: '大理沙溪',
              region: '云南大理',
              tagline: '茶马古道遗珠，古戏台与稻田间的清静镇',
              soulNote: '清晨推开古镇木窗看黑潓江起雾，午后去先锋白族书局读一本书，傍晚在玉津桥听山谷晚风。',
              honestCaveat: '从大理站乘车进古镇约 2 小时，建议避开夜班抵达，留足白日山路风景。',
              transitHint: '直飞大理后拼车约 2 小时',
              budgetHint: '人均约 ¥2,100',
              seasonFit: '冬末阳光暖融，白日穿针织衫正舒适',
              highlights: ['四方街古戏台', '先锋白族书局', '玉津桥晨雾'],
              suggestedPace: 'relaxed',
              suggestedInterests: ['古镇山野', '独立书店', '慢节奏'],
            },
            {
              city: '霞浦',
              region: '福建宁德',
              tagline: '光影与潮汐写诗的闽东海岸',
              soulNote: '不必起早追摄影团，睡饱后沿东壁海岸线散步喝手冲，黄昏在海边民宿露台看金色滩涂慢慢褪成晚霞。',
              honestCaveat: '看海极依赖晴天，临行前三天若遇阴雨建议转去闽南老城。',
              transitHint: '南京南 → 霞浦高铁约 5.5 小时',
              budgetHint: '人均约 ¥1,650',
              seasonFit: '海风清爽、淡季民宿性价比极高',
              highlights: ['东壁村日落栈道', '光影小镇', '三沙海鲜大排档'],
              suggestedPace: 'relaxed',
              suggestedInterests: ['海边日落', '海鲜美食', '放空'],
            },
            {
              city: '景德镇',
              region: '江西',
              tagline: '松弛又文艺的千年瓷都慢生活',
              soulNote: '睡到十点去雕塑瓷厂淘几只手工茶杯，午后钻进三宝村竹林喝茶，夜晚在御窑博物馆砖拱灯影下吹风。',
              honestCaveat: '周末市集人流量偏大，建议把雕塑瓷厂排在周六清早或周五。',
              transitHint: '南京南 → 景德镇北高铁约 2.5 小时',
              budgetHint: '人均约 ¥1,200',
              seasonFit: '四季皆宜，室内博物馆与窑口不怕微雨',
              highlights: ['御窑博物馆夜景', '三宝蓬艺术村', '陶溪川创意市集'],
              suggestedPace: 'relaxed',
              suggestedInterests: ['手作市集', '建筑美学', '老城美食'],
            },
          ],
        },
      ],
    },
  ];

  return { footprints, memory, counselSessions };
}

async function startStaticAndMockServer(trips) {
  const settings = {
    model: 'deepseek-chat',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    hasKey: true,
    hasAmapKey: true,
    hasAmapJsKey: false,
    searchEnabled: true,
    searchProvider: 'auto',
    fastEnabled: true,
    fastProvider: 'deepseek',
    fastModel: 'deepseek-chat',
    editorialStyle: 'literary',
    editorialStyleNote: '',
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath.startsWith('/__bridge/')) {
      const cmd = urlPath.slice('/__bridge/'.length);
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        if (cmd === 'get_settings') return res.end(JSON.stringify(settings));
        if (cmd === 'save_settings') {
          try {
            const parsed = JSON.parse(body || '{}');
            Object.assign(settings, parsed.settings || {});
          } catch {}
          return res.end(JSON.stringify(settings));
        }
        if (cmd === 'load_trip_catalog') {
          return res.end(
            JSON.stringify({
              entries: trips.map(t => ({
                locator: `trips/${t.id}.json`,
                id: t.id,
                updatedAt: t.updatedAt,
                value: t,
              })),
              hasUpgradeBackup: false,
            }),
          );
        }
        if (cmd === 'load_trips') return res.end(JSON.stringify(trips));
        if (cmd === 'load_trip') {
          const parsed = JSON.parse(body || '{}');
          return res.end(JSON.stringify(trips.find(t => t.id === parsed.id) || null));
        }
        if (cmd === 'list_trip_projects' || cmd === 'load_planning_run_summaries' || cmd === 'load_planning_runs' || cmd === 'list_planning_jobs' || cmd === 'load_api_runs' || cmd === 'list_trip_versions') {
          return res.end('[]');
        }
        if (cmd === 'ctrip_session_status' || cmd === 'dianping_session_status' || cmd === 'xhs_session_status') {
          return res.end(JSON.stringify({ status: 'signed_in', persistent: true, checkedAt: new Date().toISOString() }));
        }
        return res.end('null');
      });
      return;
    }

    let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate Chrome or Edge executable.');
}

async function main() {
  const trips = buildShowcaseTrips();
  const seed = buildSeedLocalStorage();
  const { server, baseUrl } = await startStaticAndMockServer(trips);
  const chromePath = findChrome();
  console.log(`[capture] Serving dist/ at ${baseUrl} using ${chromePath}`);

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--disable-gpu-sandbox', '--font-render-hinting=none'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
    });

    await context.addInitScript(({ footprints, memory, counselSessions }) => {
      localStorage.setItem('shitu.travel-footprints.v1', JSON.stringify(footprints));
      localStorage.setItem('shitu:traveler-memory:v1', JSON.stringify(memory));
      localStorage.setItem('shitu:counsel-sessions:v1', JSON.stringify(counselSessions));
    }, seed);

    const page = await context.newPage();
    page.on('pageerror', err => console.error('[pageerror]', err.message));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    // Wait for splash screen to finish exiting cleanly (~1.6s)
    await page.waitForTimeout(1900);
    await page.evaluate(() => document.fonts.ready);

    // 1. Home page
    await page.screenshot({ path: path.join(CAPTURES_DIR, '01-home.png') });
    console.log('[capture] Saved 01-home.png');

    // 2. Counseling Room (landing + active conversation with 3 destination proposals)
    await page.getByRole('button', { name: '心旅室' }).first().click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(CAPTURES_DIR, '02-counsel-cover.png') });
    console.log('[capture] Saved 02-counsel-cover.png');

    // Open the seeded conversation if history/session button exists
    const openHistory = page.locator('button', { hasText: /历史|对话|想找一处/ }).first();
    if (await openHistory.isVisible().catch(() => false)) {
      await openHistory.click();
      await page.waitForTimeout(600);
      const sessionBtn = page.locator('button', { hasText: '想找一处冬末暖阳小城放空三天' }).first();
      if (await sessionBtn.isVisible().catch(() => false)) {
        await sessionBtn.click();
        await page.waitForTimeout(800);
        await page.evaluate(() => window.scrollTo(0, 260));
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(CAPTURES_DIR, '02b-counsel-proposals.png') });
        console.log('[capture] Saved 02b-counsel-proposals.png');
      }
    }

    // 3. My Trips + China Footprints Atlas
    await page.getByRole('button', { name: '我的旅行' }).first().click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(CAPTURES_DIR, '03-trips.png') });
    console.log('[capture] Saved 03-trips.png');

    const fpTab = page.locator('button', { hasText: '我的足迹' }).first();
    if (await fpTab.isVisible().catch(() => false)) {
      await fpTab.click();
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(CAPTURES_DIR, '04-footprints.png') });
      console.log('[capture] Saved 04-footprints.png');
    }

    // 4. Open Chengdu Trip Detail (Daily Itinerary)
    const plansTab = page.locator('button', { hasText: '我的行程' }).first();
    if (await plansTab.isVisible().catch(() => false)) {
      await plansTab.click();
      await page.waitForTimeout(600);
    }
    const chengduCard = page.locator('button, article, h3', { hasText: '草堂问诗' }).first();
    await chengduCard.click();
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(CAPTURES_DIR, '05-plan.png') });
    console.log('[capture] Saved 05-plan.png');

    // Scroll slightly down on itinerary for a tighter timeline capture too
    await page.evaluate(() => window.scrollTo(0, 220));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(CAPTURES_DIR, '05b-plan-timeline.png') });
    console.log('[capture] Saved 05b-plan-timeline.png');

    // 5. Booklet Export Modal (Print-ready travel booklet preview)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    const bookletBtn = page.locator('button', { hasText: /折页|导出/ }).first();
    if (await bookletBtn.isVisible().catch(() => false)) {
      await bookletBtn.click();
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(CAPTURES_DIR, '06-booklet.png') });
      console.log('[capture] Saved 06-booklet.png');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }

    // 6. Settings -> 规划与文风 (Editorial Voice Presets)
    await page.getByRole('button', { name: '设置' }).first().click();
    await page.waitForTimeout(800);
    const voiceNav = page.locator('button', { hasText: '规划与文风' }).first();
    if (await voiceNav.isVisible().catch(() => false)) {
      await voiceNav.click();
      await page.waitForTimeout(700);
    }
    await page.screenshot({ path: path.join(CAPTURES_DIR, '07-settings-voice.png') });
    console.log('[capture] Saved 07-settings-voice.png');

    // 7. Render a standalone ultra-crisp 600x736 transparent Arch of Dawn brand emblem PNG for opening/closing cards!
    const emblemPage = await context.newPage();
    await emblemPage.setViewportSize({ width: 440, height: 540 });
    await emblemPage.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;padding:0;background:transparent;display:flex;align-items:center;justify-content:center;width:440px;height:540px;">
          <svg width="440" height="540" viewBox="0 0 88 108" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="sw-sp-bg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#1D4D73" />
                <stop offset="100%" stop-color="#122F49" />
              </linearGradient>
              <radialGradient id="sw-sp-halo" cx="50%" cy="62%" r="42%">
                <stop offset="0%" stop-color="#E68A5C" stop-opacity="0.52" />
                <stop offset="100%" stop-color="#E68A5C" stop-opacity="0" />
              </radialGradient>
              <linearGradient id="sw-sp-sun" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#E78B62" />
                <stop offset="100%" stop-color="#CC6239" />
              </linearGradient>
              <clipPath id="sw-sp-arch-clip">
                <path d="M23 82V44a21 21 0 0 1 42 0v38Z" />
              </clipPath>
            </defs>
            <rect x="4" y="4" width="80" height="100" rx="22" fill="url(#sw-sp-bg)" />
            <rect x="4.5" y="4.5" width="79" height="99" rx="21.5" stroke="#FAF5EC" stroke-opacity="0.16" />
            <g clip-path="url(#sw-sp-arch-clip)">
              <circle cx="44" cy="65" r="24" fill="url(#sw-sp-halo)" />
              <circle cx="44" cy="68" r="14.5" fill="url(#sw-sp-sun)" />
              <path d="M16 72c9-5.2 19-5.2 28 0s19 5.2 28 0V86H16Z" fill="#5D94B7" />
              <path d="M16 78.5c9-4.4 19-4.4 28 0s19 4.4 28 0V87H16Z" fill="#EFE5D4" />
            </g>
            <path d="M21 84V44a23 23 0 0 1 46 0v40Z" stroke="#FAF5EC" stroke-width="4.5" stroke-linejoin="miter" />
          </svg>
        </body>
      </html>
    `);
    await emblemPage.screenshot({
      path: path.join(CAPTURES_DIR, 'brand-emblem.png'),
      omitBackground: true,
    });
    console.log('[capture] Saved brand-emblem.png');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(err => {
  console.error('[capture] Fatal:', err);
  process.exit(1);
});
