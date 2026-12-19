import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookingWindow, kstToMs, addMonths } from '../src/time.js';
import { normalizeRequests } from '../src/config.js';
import { expandPlan } from '../src/flow.js';

test('예약 달 자동 결정: 18일 09:00 전후', () => {
  let w = bookingWindow(kstToMs(2026, 12, 18, 8, 59));
  assert.equal(w.targetMonth, '2027-01');
  assert.equal(w.openMonth, '2026-12');
  w = bookingWindow(kstToMs(2026, 12, 19, 19, 0));
  assert.equal(w.targetMonth, '2027-02');
  assert.equal(w.openMonth, '2027-01');
  assert.equal(w.nextOpenAt, kstToMs(2027, 1, 18, 9, 0));
  assert.equal(w.today, '2026-12-19');
});

test('addMonths: 연도 넘김', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
});

test('날짜별 코트 순서: courtsFallback이면 나머지 코트를 뒤에 붙임', () => {
  const pref = [6, 7, 5, 8, 1, 2, 3, 4, 9, 10, 11, 12];
  const [a, b, c] = normalizeRequests(
    [
      { date: '2027-02-13', start: '09:00', courts: 'any' },
      { date: '2027-02-20', start: '09:00', courts: [11, 12] },
      { date: '2027-02-27', start: '09:00', courts: [11, 12], courtsFallback: true },
    ],
    pref,
  );
  assert.deepEqual(a.courts, pref);
  assert.deepEqual(b.courts, [11, 12]);
  assert.deepEqual(c.courts, [11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('expandPlan: 면 수만큼 펼침', () => {
  const reqs = normalizeRequests([{ date: '2027-02-13', start: '09:00', count: 2 }, { date: '2027-02-20', start: '09:00' }], [1]);
  const plan = expandPlan(reqs);
  assert.deepEqual(plan.map((p) => [p.idx, p.date]), [[1, '2027-02-13'], [2, '2027-02-13'], [3, '2027-02-20']]);
});
