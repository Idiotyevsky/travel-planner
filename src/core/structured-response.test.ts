import {it,expect,vi} from 'vitest';
import {readStructuredResponse} from './structured-response';

it('有效内容直接交付，不能解析的内嵌引号只纠正一次，不静默丢弃整个总览',async()=>{
 const correct=vi.fn(async()=>JSON.stringify({title:'澳门',fixedEvents:[{sourceText:'mustVisit:澳门大赛车博物馆'}],bookings:[{id:'observed-hotel'}]}));
 expect(await readStructuredResponse('{"title":"澳门"}',correct)).toEqual({title:'澳门'});expect(correct).not.toHaveBeenCalled();
 const malformed='{"fixedEvents":[{"sourceText":"mustVisit":"澳门大赛车博物馆"；"notes":"合成测试""}],"bookings":[{"id":"observed-hotel"}]}';
 expect(await readStructuredResponse(malformed,correct)).toMatchObject({bookings:[{id:'observed-hotel'}]});expect(correct).toHaveBeenCalledTimes(1);
});
it('纠正仍失败时明确报错，不循环请求或把错误当成功',async()=>{
 const correct=vi.fn(async()=>'{"sourceText":"a":"b"；"c":"d""}');
 await expect(readStructuredResponse('{"sourceText":"a":"b"；"c":"d""}',correct)).rejects.toThrow();expect(correct).toHaveBeenCalledTimes(1);
});
