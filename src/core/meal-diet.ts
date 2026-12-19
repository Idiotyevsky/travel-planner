import { factValidity } from './evidence-freshness';
import type { Check, Source, TravelPlan, TripDraft } from './types';

type DietDraft = Pick<TripDraft, 'diet' | 'dietRestrictions'>;
type Meal = TravelPlan['days'][number]['items'][number];
type Restriction = { kind: 'avoid' | 'allergy' | 'vegetarian' | 'vegan'; label: string };

const splitFoods = (value = '') => value.normalize('NFKC').split(/[、,，;；\r\n]+/).map(name => name.trim()).filter(Boolean);
const aliasGroups = ['花生 落花生 花生油', '虾 明虾 龙虾 虾仁 虾酱 虾皮', '蟹 螃蟹 蟹肉 蟹黄', '牛奶 乳制品 奶油 黄油 奶酪 奶粉 乳清 牛乳', '鸡蛋 蛋黄 蛋白 鸡蛋液', '芝麻 芝麻酱 芝麻油 香油', '辣 辣椒 辣油 辣酱 麻辣 微辣 香辣'].map(line => line.split(' '));
const animalIngredients = ['猪肉', '牛肉', '羊肉', '鸡肉', '鸭肉', '鱼肉', '鱼露', '虾', '螃蟹', '蟹肉', '蚝油', '蛤蜊', '荤汤', '鸡汤', '猪油', '扣肉', '烤鸭', '烤鱼', '红烧肉', '肉包', '肉末', '排骨'];
const nonVegan = [...animalIngredients, '鸡蛋', '蛋黄', '牛奶', '奶油', '黄油', '奶酪', '乳清', '奶粉', '蜂蜜'];
const unique = (strings: string[]) => [...new Set(strings)];

export function dietRequirements(draft: DietDraft): Restriction[] {
  const { dietRestrictions: structured } = draft;
  const legacy = splitFoods(draft.diet);
  const allergies: string[] = [], avoided: string[] = [];
  let style = structured?.style;
  for (const phrase of legacy) {
    if (/^(?:只吃|仅吃|必须|严格)?\s*(?:纯素|全素)(?:食)?$/.test(phrase)) style = 'vegan';
    else if (style !== 'vegan' && /^(?:只吃|仅吃|必须|严格)\s*(?:素食|素餐)$/.test(phrase)) style = 'vegetarian';
    const allergy = /^(?:对)?([\p{Script=Han}A-Za-z]{1,16}?)(?:严重)?过敏$/u.exec(phrase)?.[1] || /^(?:食物)?过敏\s*[:：]\s*([\p{Script=Han}A-Za-z]{1,16})$/u.exec(phrase)?.[1];
    if (allergy && !/^(?:不|未|没有|无|不过)/.test(allergy) && !/食物|严重|尚不明确|情况/.test(allergy)) allergies.push(allergy);
    const avoid = /^(?:绝对)?(?:不吃|不能吃|忌食|禁止食用|必须避免)\s*([\p{Script=Han}A-Za-z]{1,16})$/u.exec(phrase)?.[1];
    if (avoid) avoided.push(avoid);
  }
  const allergyNames = unique([...splitFoods(structured?.allergens), ...allergies]);
  return [
    ...allergyNames.map((label): Restriction => ({ kind: 'allergy', label })),
    ...unique([...splitFoods(structured?.avoid), ...avoided]).filter(label => !allergyNames.includes(label)).map((label): Restriction => ({ kind: 'avoid', label })),
    ...(style ? [{ kind: style, label: style === 'vegan' ? '纯素' : '素食' } satisfies Restriction] : []),
  ];
}

export function mealDietInstruction(draft: DietDraft) {
  const requirements = dietRequirements(draft);
  if (!requirements.length) return '';
  return `必须满足的饮食条件 ${JSON.stringify(requirements)}。不要安排明确含禁忌食材的菜品，也不要把普通餐厅或菜单文字当作过敏安全保证。缺少证据时保留用餐时段或区域，明确配料或过敏原接触条件待核对。`;
}

export function termsFor(restriction: Restriction) {
  if (restriction.kind === 'vegetarian') return animalIngredients;
  if (restriction.kind === 'vegan') return nonVegan;
  return aliasGroups.find(group => group.includes(restriction.label)) || [restriction.label];
}

const contains = (text: string, term: string) => {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const english = /[A-Za-z]/.test(term);
  return [...text.matchAll(new RegExp(english ? `\\b${escaped}\\b` : escaped, 'gi'))];
};

function ingredientHit(text: string, terms: string[]) {
  for (const clause of text.normalize('NFKC').split(/[。！？!?,，;；、\n]/)) {
    for (const term of terms) for (const hit of contains(clause, term)) {
      const before = clause.slice(Math.max(0, hit.index - 18), hit.index);
      if (/(?:不要|避免|不得|不可|不能|不含|不加|不放|不吃|不使用|不点|没有加|未添加|无|去掉|另放|忌)(?:再|放|添加|食用|使用|任何|\s)*$/.test(before) ||
          /(?:询问|确认|核对|待核)\s*(?:是否)?(?:加了|使用|包含|含有|含)?\s*$|(?:是否|可能)(?:添加|使用|包含|含有|含)?\s*$/.test(before) ||
          /过敏|单独准备|需回避/.test(clause.slice(hit.index + term.length, hit.index + term.length + 4))) continue;
      return term;
    }
  }
}

function mealConflict(meal: Meal, requirements: Restriction[]) {
  const removeVenue = (text: string) => meal.location.length >= 3 ? text.replaceAll(meal.location, '') : text;
  return unique(requirements.flatMap(requirement => {
    const named = ingredientHit(removeVenue(meal.title), termsFor(requirement));
    const proposed = /推荐|食用|吃|尝|点|品尝|配|提供|享用|包含|含有|菜品|浇/.test(meal.description) ? ingredientHit(removeVenue(meal.description), termsFor(requirement)) : undefined;
    const conflict = named ?? proposed;
    return conflict ? [conflict] : [];
  }));
}

function observedConditions(meal: Meal, sources: readonly Source[], now: number) {
  const title = meal.title.trim(), venue = meal.location.trim();
  if (title.length < 3 || venue.length < 3 || /附近|周边|一带|服务区|待核|自由/.test(venue)) return [];
  return sources.flatMap(source => {
    if (!meal.sourceIds.includes(source.id) || source.kind !== 'web' || source.state !== 'read' || !source.content || !factValidity(source, 'rules', now).fresh) return [];
    return source.content.split(/[。！？!？\r\n]/).filter(line => line.includes(title) && (line.includes(venue) || source.title.includes(venue)) && !/曾|停供|无法|可能|待核|可做|如需|可选|另外|可另|仅供参考/.test(line));
  });
}

function satisfies(line: string, requirement: Restriction) {
  if (requirement.kind === 'vegetarian' || requirement.kind === 'vegan') {
    return !ingredientHit(line, termsFor(requirement)) && (requirement.kind === 'vegan' ? /纯素|全素/.test(line) : /素食|纯素|全素/.test(line));
  }
  if (requirement.kind === 'allergy') return false;
  return termsFor(requirement).some(term => contains(line, term).some(match => /不含\s*$|不使用\s*$|无\s*$/.test(line.slice(0, match.index)))) && !ingredientHit(line, termsFor(requirement));
}

export function mealDietChecks(plan: Pick<TravelPlan, 'days'>, draft: DietDraft, sources: readonly Source[] = [], now = Date.now()): Check[] {
  const requirements = dietRequirements(draft);
  if (!requirements.length) return [];
  const isMeal = (item: Meal) => item.category === 'meal' || /^(?:早餐|午餐|晚餐)[：:]/.test(item.title);
  return plan.days.flatMap(day => {
    const meals = day.items.filter(isMeal);
    if (!meals.length && [['11:30', '13:30'], ['17:30', '19:30']].some(([start, end]) => day.items[0]?.start <= start && day.items.at(-1)!.end >= end)) {
      return [{ severity: 'warning', code: 'diet_meal_unverified', scope: day.date, message: `${day.date} 尚未安排可核对饮食要求的用餐。` } satisfies Check];
    }
    return meals.flatMap((meal): Check[] => {
      const conflict = mealConflict(meal, requirements);
      const scope = `${day.date}:${meal.start}`;
      if (conflict.length) return [{ severity: 'error', code: 'diet_meal_conflict', scope, message: `${day.date} ${meal.start}「${meal.title}」安排了饮食要求中需避开的${conflict.join('、')}。` }];
      const lines = observedConditions(meal, sources, now);
      const reported = unique(lines.flatMap(line => requirements.flatMap(rule => ingredientHit(line.replaceAll(meal.location, ''), termsFor(rule)) || [])));
      if (reported.length) return [{ severity: 'error', code: 'diet_meal_conflict', scope, message: `${day.date} ${meal.start}「${meal.title}」的引用资料列出了需避开的${reported.join('、')}。` }];
      const pending = requirements.filter(requirement => !lines.some(line => satisfies(line, requirement)));
      if (!pending.length) return [];
      const missing = pending.map(({ kind, label }) => kind === 'allergy' ? `${label}的配料与制作时的接触风险` : `${label}适用条件`);
      return [{ severity: 'warning', code: 'diet_meal_unverified', scope, message: `${day.date} ${meal.start}「${meal.title}」的${missing.join('、')}待核对。` }];
    });
  });
}
