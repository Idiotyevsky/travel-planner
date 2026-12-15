export const budgetCategories = ['intercity', 'lodging', 'food', 'tickets', 'local'] as const;
export type BudgetCategory = typeof budgetCategories[number];

export function budgetCategory(label: string): BudgetCategory | undefined {
  if (budgetCategories.includes(label as BudgetCategory)) return label as BudgetCategory;
  if (/往返|跨城|机票|高铁|大交通|长途客运|公路客运|长途汽车|客运轮渡|轮渡票/.test(label)) return 'intercity';
  if (/酒店|住宿|房费|客房/.test(label)) return 'lodging';
  if (/餐饮|餐费|吃饭|早餐|午餐|晚餐|食物/.test(label)) return 'food';
  if (/门票|票款|景区|景点|体验|专馆/.test(label)) return 'tickets';
  if (/市内|公交|地铁|打车|接驳|摆渡|旅游专线/.test(label)) return 'local';
}
