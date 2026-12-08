/* eslint-disable @typescript-eslint/no-explicit-any */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUsageReport, getUsage, isOwner, quotaPeriods } from '../src/usage';

test('quota periods follow Pacific time, in winter and in summer', () => {
  const winter = quotaPeriods(new Date('2026-12-08T05:00:00Z')); // still 7 Dec in California
  assert.equal(winter.dayStart.toISOString(), '2026-12-07T08:00:00.000Z');
  assert.equal(winter.dayResetsAt.toISOString(), '2026-12-08T08:00:00.000Z');
  assert.equal(winter.monthStart.toISOString(), '2026-12-01T08:00:00.000Z');
  const summer = quotaPeriods(new Date('2026-06-15T12:00:00Z'));
  assert.equal(summer.dayStart.toISOString(), '2026-06-15T07:00:00.000Z');
});

test('report asks for daily database counts and monthly requests', async () => {
  const asked: [string, string][] = [];
  const report = await buildUsageReport(async (metric, start) => {
    asked.push([metric, start]);
    return 10;
  }, new Date('2026-12-08T12:00:00Z'));
  assert.deepEqual(report.items.map((i) => [i.id, i.used, i.limit]), [
    ['reads', 10, 50_000],
    ['writes', 10, 20_000],
    ['deletes', 10, 20_000],
    ['requests', 10, 2_000_000],
  ]);
  assert.equal(asked[0][1], '2026-12-08T08:00:00.000Z');
  assert.equal(asked[3][1], '2026-12-01T08:00:00.000Z');
});

test('only listed owner emails may read usage', async () => {
  assert.equal(isOwner('Me@Example.com', 'me@example.com, other@example.com'), true);
  assert.equal(isOwner('someone@example.com', 'me@example.com'), false);
  assert.equal(isOwner(undefined, 'me@example.com'), false);
  assert.equal(isOwner('me@example.com', ''), false, 'unset list denies everyone');

  process.env.OWNER_EMAILS = 'me@example.com';
  const call = (auth: any) => Promise.resolve(getUsage.run({ data: {}, auth } as any));
  await assert.rejects(call(undefined), /Sign in/);
  await assert.rejects(call({ uid: 'x', token: { email: 'someone@example.com' } }), /only to the owner/);
});
