import { expect, it, vi } from 'vitest';
import { retryRejected, toolFailure } from './tool-result';

it('保留服务端长等待时间，不提前重试', async () => {
  const error = { status: 429, error: '稍后重试', retryAfter: 60000 };
  const run = vi.fn().mockRejectedValue(error);
  expect(toolFailure(error).retryAfter).toBe(60000);
  await expect(retryRejected(run, new AbortController().signal)).rejects.toEqual(error);
  expect(run).toHaveBeenCalledTimes(1);
});

it('明确拒绝且允许短等待时仅重试一次', async () => {
  const run = vi.fn().mockRejectedValueOnce({status:429,retryAfter:0}).mockResolvedValue('ok');
  await expect(retryRejected(run,new AbortController().signal)).resolves.toBe('ok');
  expect(run).toHaveBeenCalledTimes(2);
});

it('预算文字不冒充请求额度耗尽，证据错误允许模型纠正',()=>{
 expect(toolFailure(new Error('估算样本须引用原文，不能用预算额度代替')).code).toBe('invalid_input');
 expect(toolFailure(new Error('估算须说明采用依据，不能把预算上限当作报价')).code).not.toBe('limit');
 expect(toolFailure(new Error('本轮调查次数或时限已达上限，保留已完成的决策。')).code).toBe('limit');
 expect(toolFailure(Object.assign(new Error('本轮比较金额超过预算上限'),{code:'invalid_input'}))).toMatchObject({code:'invalid_input',outcome:'not_completed'});
});
