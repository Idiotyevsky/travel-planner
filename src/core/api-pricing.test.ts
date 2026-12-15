import { expect, it } from 'vitest';
import { apiCallSchema, apiRunSchema, usageTotals } from './api-usage';
import { callPrice, formatCost, pricingBand } from './api-pricing';

const call = () => apiCallSchema.parse({ id:'c', operation:'chat',stage:'research', model:'deepseek-flash',status:'success',startedAt:'2026-10-27T01:00:00Z',durationMs:100,inputChars:0,inputTokens:1000,outputTokens:100,cacheHitTokens:600,pricingVersion:'deepseek-cny-2026-10-27',dispatched:true });
it.each([['08:59:59','offpeak'],['09:00:00','peak'],['11:59:59','peak'],['12:00:00','offpeak'],['13:59:59','offpeak'],['14:00:00','peak'],['17:59:59','peak'],['18:00:00','offpeak']])('Beijing boundary %s uses %s', (time,band)=>expect(pricingBand(`2026-10-27T${time}+08:00`)).toBe(band));
it('handles holiday ranges, makeup weekends and unknown calendars without host timezone',()=>{
  expect(pricingBand('2026-10-02T02:00:00Z')).toBe('offpeak');
  expect(pricingBand('2026-10-10T02:00:00Z')).toBe('offpeak');
  expect(pricingBand('2026-10-09T02:00:00Z')).toBe('peak');
  expect(pricingBand('2027-02-10T02:00:00Z')).toBeNull();
  expect(pricingBand('2027-02-10T12:00:00Z')).toBe('offpeak');
});
it('uses request creation time and keeps exact sub-cent costs',()=>{
  const c=call();expect(formatCost(callPrice(c).units!)).toBe('0.001624');
  c.pricingAt='2026-10-27T00:59:59Z';expect(formatCost(callPrice(c).units!)).toBe('0.000812');
  c.inputTokens=1;c.cacheHitTokens=1;c.outputTokens=0;expect(formatCost(callPrice(c).units!)).toBe('0.00000002');
  c.inputTokens=0;c.cacheHitTokens=null;expect(formatCost(callPrice(c).units!)).toBe('0');
});
it('sums integer charges, includes search and retains incomplete requests separately',()=>{
  const c=call();c.inputTokens=1;c.cacheHitTokens=1;c.outputTokens=0;
  const r=apiRunSchema.parse({id:'r',kind:'planning',title:'收费',policy:'balanced',status:'completed',startedAt:c.startedAt,updatedAt:c.startedAt,calls:[...Array.from({length:100},(_,i)=>({...c,id:String(i)})),{...c,id:'search',operation:'search',searchCharged:true},{...c,id:'missing',cacheHitTokens:null},{...c,id:'reuse',status:'cached'}]});
  expect(usageTotals([r,r])).toMatchObject({modelCost:'0.000004',searchCost:'0.005',totalCost:'0.005004',pricedModels:100,unpricedModels:1,cached:1});
});
