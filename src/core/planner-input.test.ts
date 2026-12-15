import { describe, it, expect } from 'vitest';
import { emptyDraft } from './types';
import { chooseCompanions, chooseTravelers } from './planner-input';
describe('linked travelers and companions',()=>{
 it('fixed descriptions set exact headcount',()=>{const draft={...emptyDraft(),travelers:5,roomCount:3};expect(chooseCompanions(draft,'两人同行')).toMatchObject({travelers:2,roomCount:3});expect(chooseCompanions(draft,'独自旅行').travelers).toBe(1);});
 it('group descriptions retain larger groups and lift solo count',()=>{for(const label of ['亲子出游','带长辈','朋友结伴']){expect(chooseCompanions(emptyDraft(),label).travelers).toBe(2);expect(chooseCompanions({...emptyDraft(),travelers:6},label).travelers).toBe(6);}});
 it('count edits remove incompatible fixed descriptions',()=>{expect(chooseTravelers(emptyDraft(),2).companions).toBe('两人同行');expect(chooseTravelers({...emptyDraft(),companions:'两人同行'},4).companions).toBe('朋友结伴');expect(chooseTravelers({...emptyDraft(),companions:'亲子出游'},1).companions).toBe('独自旅行');});
 it('count edits preserve meaningful group descriptions and manual rooms',()=>{expect(chooseTravelers({...emptyDraft(),companions:'亲子出游',roomCount:2},3)).toMatchObject({travelers:3,companions:'亲子出游',roomCount:2});});
});
