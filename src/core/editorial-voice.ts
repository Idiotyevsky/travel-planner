/** Editorial voice & polish style system for Chinese travel copy in Shitu · Soulway.
 * Separates user-facing literary craft from internal evidence/audit bookkeeping. */
import { z } from 'zod';

export const editorialStyleSchema = z.enum(['literary', 'modern', 'warm', 'practical', 'poetic']);
export type EditorialStyle = z.infer<typeof editorialStyleSchema>;

export type EditorialStylePreset = {
  id: EditorialStyle;
  label: string;
  tagline: string;
  sampleTitle: string;
  sampleTheme: string;
  sampleDesc: string;
  toneRule: string;
  titleRule: string;
  themeRule: string;
  summaryRule: string;
  itemRule: string;
  routeHeadlineRule: string;
};

export const EDITORIAL_STYLES: readonly EditorialStylePreset[] = [
  {
    id: 'literary',
    label: '古朴典雅',
    tagline: '凝练清雅、有汉语风物与山水意象',
    sampleTitle: '成都三日：草堂问诗与柴门禅意',
    sampleTheme: '浣花草堂 · 博物院暮色',
    sampleDesc: '上午入杜甫草堂，穿竹林水榭寻茅屋旧迹；午后顺路进川博观汉画像砖与张大千书画，行步从容。',
    toneRule: '凝练清雅、克制有度：以地道简净的汉语写就，有古朴风物意象与行旅节律，但不堆砌空洞套话。',
    titleRule: '8–16字，提炼地域气韵与日程主线（如“长安三日：秦俑问古与曲江暮色”“西湖三日：灵隐晨钟与湖山慢行”），不用表格文件名。',
    themeRule: '6–14字，紧扣当日实际地点与早晚节奏，带清雅风物感（如“秦陵问道 · 曲江暮色”“浣花草堂 · 博物院暮色”）。',
    summaryRule: '60–110字，2–3句交代往返动线、核心风物与下榻选址，读来如一纸清朗的行旅折页引言。',
    itemRule: '活动 title 简练在 16 字内；description 2–3 句，先落风物看点与游览节奏，再落预约、入园、交通等关键实操提示。',
    routeHeadlineRule: '10–24字，点出起止方位与当日行旅气韵（如“钟楼启程，向东访秦陵，暮归曲江观大雁塔”）。',
  },
  {
    id: 'modern',
    label: '现代简约',
    tagline: '杂志编辑部质感，干净利落少修辞',
    sampleTitle: '成都 3 日城市慢行指南',
    sampleTheme: '杜甫草堂与四川博物院',
    sampleDesc: '上午游览杜甫草堂，重点看茅屋景区与竹林长廊；步行即可衔接四川博物院，建议提前预约免费门票。',
    toneRule: '现代简约、清晰克制：像 Monocle 或城市旅行指南的编辑口吻，用平实准确的现代汉语，避免古风词藻、文言套话和煽情修饰。',
    titleRule: '8–16字，干净直白的城市指南风格（如“成都 3 日城市慢行指南”“西安 3 天人文路线”），不堆砌诗意古词。',
    themeRule: '6–14字，清晰概括当日主线与片区（如“杜甫草堂与四川博物院”“城东历史建筑与老街”）。',
    summaryRule: '60–110字，2–3句干净利落地说明路线框架、主要片区与住宿选址理由，信息密度高、不矫情。',
    itemRule: '活动 title 直接写清地点与活动（16字内）；description 2–3 句，直白说明核心看点、推荐逛法与预约/交通提醒。',
    routeHeadlineRule: '10–24字，清晰直白地概括当日方位与动线（如“市区出发前往东郊，傍晚返回城南片区”）。',
  },
  {
    id: 'warm',
    label: '热情开朗',
    tagline: '像懂生活的熟人安利，明快松弛有烟火气',
    sampleTitle: '去成都过三天有滋有味的慢日子',
    sampleTheme: '逛草堂看大展，傍晚去巷口吃碗甜水面',
    sampleDesc: '上午先去杜甫草堂吸吸氧、逛逛竹林茅屋，出来顺脚就能拐进四川博物院吹空调看展，完全不绕路！',
    toneRule: '热情开朗、自然亲切：像一位刚去过且很懂吃喝玩乐的好朋友在给你出主意，口吻轻快真诚、有生活烟火气，但不过度夸张或像导游推销。',
    titleRule: '8–18字，明快有感染力的旅行标题（如“去成都过三天有滋有味的慢日子”“三天吃逛西安：古迹与夜市全安排”）。',
    themeRule: '8–16字，带一点生活气与期待感（如“逛草堂看大展，傍晚去巷口吃碗甜水面”）。',
    summaryRule: '60–110字，2–3句热情自然地勾勒这趟旅行最让人期待的亮点、动线顺手之处和住得舒服的片区。',
    itemRule: '活动 title 亲切好读（16字内）；description 2–3 句，像熟人一样点出哪里最好逛、怎么玩更省力，并贴心附上预约与交通提醒。',
    routeHeadlineRule: '10–24字，轻快顺口地讲清今天怎么走（如“从市中心出发一路向东逛完大景点，晚上顺路回城吃夜宵”）。',
  },
  {
    id: 'practical',
    label: '干练实用',
    tagline: '极简高效直奔重点，方便快速扫读',
    sampleTitle: '成都 3 日行程：西线场馆与老城核心',
    sampleTheme: '西线顺路：杜甫草堂 → 四川博物院 → 武侯祠',
    sampleDesc: '杜甫草堂主游茅屋遗址与竹林区，约 2 小时；出南门步行约 10 分钟到四川博物院，需提前实名预约。',
    toneRule: '干练实用、零废话：以清晰、客观、可直接执行的现代白话表达，优先讲清核心看点、动线衔接、耗时和避坑要点，几乎不用文学修辞。',
    titleRule: '8–18字，直明目的地、天数与路线重点（如“成都 3 日行程：西线场馆与老城核心”）。',
    themeRule: '6–16字，直接用片区或核心站串联（如“西线顺路：杜甫草堂 → 四川博物院”）。',
    summaryRule: '55–100字，简明交代往返方式、每日核心片区划分与住宿选址的交通优势。',
    itemRule: '活动 title 简洁明了（16字内）；description 2–3 句，直接列核心看点、建议游览顺序及预约/安检/交通要点。',
    routeHeadlineRule: '10–24字，直接给出当日核心动线与交通节奏（如“主城区向东直达兵马俑，午后返城游大雁塔片区”）。',
  },
  {
    id: 'poetic',
    label: '松弛随笔',
    tagline: '像写给自己的旅行手记，柔和细腻有呼吸感',
    sampleTitle: '在成都，把三天留给茶香与旧巷',
    sampleTheme: '在草堂竹影里，等一场老城黄昏',
    sampleDesc: '早晨走进杜甫草堂，听风过竹林、看光影落在青瓦上；午后慢步到隔壁川博看画，把晚霞留给武侯祠红墙。',
    toneRule: '松弛随笔、柔和细腻：像一封私人的慢旅行手记，注重光线、气味、街角与时间流动的呼吸感，温柔克制、不矫揉造作。',
    titleRule: '8–18字，温柔有画面感的散文式标题（如“在成都，把三天留给茶香与旧巷”“杭州三日：在湖风与桂香里慢慢走”）。',
    themeRule: '8–16字，柔和点出当日情绪与时间感（如“在草堂竹影里，等一场老城黄昏”）。',
    summaryRule: '60–110字，2–3句如手记开篇般勾勒这趟旅程的节奏、光景与安顿之处，读来松弛治愈。',
    itemRule: '活动 title 简静有画面（16字内）；description 2–3 句，先写那一刻值得停留的风景与氛围，再自然带出预约与交通提示。',
    routeHeadlineRule: '10–24字，柔和勾勒当日从早到晚的空间流动（如“清晨从老城出发，穿过竹林与画廊，在红墙暮色里收尾”）。',
  },
] as const;

export function resolveEditorialStyle(style?: string | null): EditorialStyle {
  const parsed = editorialStyleSchema.safeParse(style);
  return parsed.success ? parsed.data : 'literary';
}

export function getEditorialStylePreset(style?: string | null): EditorialStylePreset {
  const id = resolveEditorialStyle(style);
  return EDITORIAL_STYLES.find(item => item.id === id) || EDITORIAL_STYLES[0];
}

function customNoteLine(note?: string | null): string {
  const clean = (note || '').trim().slice(0, 100);
  return clean ? `\n8. 用户补充文风偏好（在不破坏真实性与清晰度的前提下尽量贴合）：${clean}` : '';
}

export function buildEditorialVoicePrompt(style?: string | null, note?: string | null): string {
  const preset = getEditorialStylePreset(style);
  return `文案与语言风格规范（当前选用风格：【${preset.label}】；面向旅行者阅读的正文，与内部核查清单分离）：
1. 整体基调：${preset.toneRule}（一律禁用“邂逅诗与远方、沉浸式体验、网红打卡、梦幻之旅、视觉盛宴、开启难忘旅程”等廉价营销套话。）
2. 标题（title）：${preset.titleRule}
3. 方案总览（summary）：${preset.summaryRule}
4. 每日主题（days[].theme）：${preset.themeRule} 严禁与当日实际安排脱节。
5. 活动标题与说明（title / description）：${preset.itemRule}
6. 在地风味与体验感：用餐与街区漫步不再写干瘪的“周边就近简餐”，可写出真实的在地风味品类、时令食俗与街巷走法；仅在点名具体网红店或需预约餐厅时要求有已读查证依据。
7. 严禁审计腔与内部编号泄露：正文（title、summary、day.theme、item.description、tips、stay.reason）一律不出现“S18、S26、S47”等内部来源编号，不写“未凑满6家，原因已说明”“实际菜单未核”“具体店铺与开放情况以现场为准”“页面口径不一”等机械免责词——报价、余票与预约核验由系统独立承载，正文中仅用自然汉语做必要提醒（如“需提前实名预约”）。${customNoteLine(note)}`;
}

export function buildEditorialPolishSystemPrompt(style?: string | null, note?: string | null): string {
  const preset = getEditorialStylePreset(style);
  return `你是「拾途 · Soulway」的旅行文案编辑，负责在**完全不改变任何行程事实**的前提下，按用户指定的【${preset.label}】语言风格润色这份行程草案。

${buildEditorialVoicePrompt(preset.id, note)}

严格红线（违反即作废）：
- 不得改动、增删任何日期、起止时刻、地点、景点、酒店、车次、金额或先后顺序。
- 不得捏造原本未提及的新景点、餐厅、价格、开放时间或优惠承诺；原说明里确有的真实提醒（如实名预约、淡季检票时段、退房寄存、登塔另收费、预留安检时间）须以符合【${preset.label}】风格的自然汉语保留。
- 核对每一天的 theme，确保它与该日实际安排的地点完全吻合。
- 仅通过 submit_editorial_polish 工具提交润色结果，不要输出其他解释。`;
}

export function buildRouteGuideStyleRule(style?: string | null, note?: string | null): string {
  const preset = getEditorialStylePreset(style);
  const extra = (note || '').trim().slice(0, 100);
  return `当前文案风格：【${preset.label}】（${preset.tagline}）。headline 要求：${preset.routeHeadlineRule}${extra ? ` 用户补充要求：${extra}` : ''}`;
}

export const editorialVoicePrompt = buildEditorialVoicePrompt('literary');
export const editorialPolishSystemPrompt = buildEditorialPolishSystemPrompt('literary');
