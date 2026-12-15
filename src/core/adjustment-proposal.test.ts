import { expect, it, vi } from 'vitest';
import { approvePlanningProposal, needsProposalReview, proposalBase, proposalImpact } from './adjustment-proposal';
import { demoTrip } from './demo';
import { newPlanningRun, planningRunSchema, type PlanningRun } from './planning-run';
import { commitPlanningSubmission, prepareTripWrite, stagePlanningSubmission } from './planning-submission';

function staged() {
  const previous = prepareTripWrite(demoTrip());
  const result = structuredClone(previous);
  result.plan.days[1].items[0].end = '09:45';
  const run = newPlanningRun(previous.draft, 'pending', previous, '调整第二天的出发时段');
  stagePlanningSubmission(run, result, previous.updatedAt, 'pending');
  return { run: planningRunSchema.parse(JSON.parse(JSON.stringify(run))) as PlanningRun, previous, result };
}

it('调整草案跨检查点恢复，采用前不进入正式写入', async () => {
  const { run, previous, result } = staged();
  expect(proposalImpact(previous, result)).toMatchObject({ routeChanged: true, days: [{ date: previous.plan.days[1].date }] });
  const stage = structuredClone(run.submission);
  const write = vi.fn(async () => result);
  const runtime = { run, save: async () => {} };
  await expect(commitPlanningSubmission(runtime, write)).rejects.toThrow('先查看差异');
  expect(write).not.toHaveBeenCalled();
  approvePlanningProposal(run, previous);
  expect(run.submission).toEqual({ ...stage, review: 'approved' });
  expect(await commitPlanningSubmission(runtime, write)).toMatchObject({ finalized: true, trip: result });
  expect(write).toHaveBeenCalledTimes(1);
});

it('时间调整可保留另一窗口独立修改的出行勾选，其他冲突需重新核对', () => {
  const { run, previous, result } = staged();
  const item = previous.plan.packing[0];
  const latest = { ...previous, packedItems: [item], updatedAt: new Date(Date.parse(previous.updatedAt) + 60_000).toISOString() };
  expect(proposalBase(run, latest).state).toBe('packing');
  const conflicting = { ...latest, plan: { ...latest.plan, title: '另一窗口的方案修改' } };
  expect(proposalBase(run, conflicting).state).toBe('conflict');
  expect(() => approvePlanningProposal(run, conflicting)).toThrow('当前行程');
  const commandId = run.submission!.commandId;
  approvePlanningProposal(run, latest);
  expect(run.submission).toEqual({ baseUpdatedAt: latest.updatedAt, commandId, review: 'approved' });
  expect(run.result?.packedItems).toEqual([item]);
  expect(run.result?.plan.days[1].items[0].end).toBe(result.plan.days[1].items[0].end);
});

it('受限补查保持直接提交，住宿比较仅在采用房型或金额改变时需要确认', () => {
  const { previous, result } = staged();
  expect(needsProposalReview(newPlanningRun(previous.draft, 'initial'), result)).toBe(false);
  const run = newPlanningRun(previous.draft, 'only-evidence', previous, { operation: 'booking_evidence', instruction: '核对退改' });
  expect(needsProposalReview(run, result)).toBe(false);
  run.mode = 'hotel_review';
  expect(needsProposalReview(run, previous)).toBe(false);
  result.plan.bookings.find(booking => booking.category === 'hotel')!.options[0].price = 520;
  expect(needsProposalReview(run, result)).toBe(true);
});
