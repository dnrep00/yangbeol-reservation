import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates, countBooked, removeFinished } from '../src/planner.js';
import { normalizeRequests, parseReqString, ConfigError } from '../src/config.js';
import { computeOpenAt, openedMonth, fmtKST, parseKST, kstToMs } from '../src/time.js';
import { classifyMessage } from '../src/reserver.js';
import { findReservation, takenKey, isClosedState } from '../src/site.js';

const day = (overrides = {}) => [
  { time_no: '1031', time_nm: '1부', start: '06:00', end: '08:00', available: true, amount: 55000 },
  { time_no: '1032', time_nm: '2부', start: '08:00', end: '10:00', available: true, amount: 55000 },
  { time_no: '1033', time_nm: '3부', start: '11:00', end: '13:00', available: true, amount: 55000 },
  { time_no: '1034', time_nm: '4부', start: '13:00', end: '15:00', available: true, amount: 55000 },
].map((s) => ({ ...s, ...(overrides[s.time_no] || {}) }));

const PREF = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

test('시작시각으로 매칭, 코트 선호 순서 유지', () => {
  const [req] = normalizeRequests([{ date: '2027-01-09', start: '08:00', courts: [3, 1, 2] }], PREF);
  const tables = new Map([[1, day()], [2, day()], [3, day({ 1032: { available: false } })]]);
  const c = findCandidates(req, tables);
  assert.deepEqual(c.map((x) => x.court), [1, 2]);
  assert.equal(c[0].place, '25');
  assert.deepEqual(c[0].timeNos, ['1032']);
  assert.equal(c[0].start, '08:00');
});

test('회차명(2부)으로 매칭', () => {
  const [req] = normalizeRequests([{ date: '2027-01-09', part: '2부', courts: [1] }], PREF);
  const c = findCandidates(req, new Map([[1, day()]]));
  assert.deepEqual(c[0].timeNos, ['1032']);
  const weekend = day().map((s) => ({ ...s, time_nm: `${s.time_nm}(주말)` }));
  assert.deepEqual(findCandidates(req, new Map([[1, weekend]]))[0].timeNos, ['1032']);
});

test('연속 회차는 같은 코트에서 모두 비어 있어야 함', () => {
  const [req] = normalizeRequests([{ date: '2027-01-09', start: ['06:00', '08:00'], courts: 'any' }], PREF);
  const tables = new Map([[1, day({ 1032: { available: false } })], [2, day()]]);
  const c = findCandidates(req, tables);
  assert.equal(c.length, 1);
  assert.equal(c[0].court, 2);
  assert.deepEqual(c[0].timeNos, ['1031', '1032']);
  assert.equal(c[0].label, '1부+2부 06:00~10:00');
  assert.equal(c[0].amount, 110000);
});

test('표에서 인접하지 않은 회차는 함께 신청 불가', () => {
  const [req] = normalizeRequests([{ date: '2027-01-09', start: ['06:00', '11:00'], courts: [1] }], PREF);
  assert.equal(findCandidates(req, new Map([[1, day()]])).length, 0);
});

test('sameCourt=false 이면 회차별로 나뉨', () => {
  const reqs = normalizeRequests([{ date: '2027-01-09', start: ['06:00', '11:00'], sameCourt: false }], PREF);
  assert.equal(reqs.length, 2);
  assert.deepEqual(reqs.map((r) => r.id), ['1.1', '1.2']);
});

test('이미 잡은(taken) 슬롯 제외', () => {
  const [req] = normalizeRequests([{ date: '2027-01-09', start: '08:00', courts: [1, 2] }], PREF);
  const taken = new Set([takenKey('2027-01-09', '25', '1032')]);
  const c = findCandidates(req, new Map([[1, day()], [2, day()]]), taken);
  assert.deepEqual(c.map((x) => x.court), [2]);
});

test('설정 검증 오류', () => {
  assert.throws(() => normalizeRequests([{ date: '2027-02-30', start: '08:00' }], PREF), ConfigError);
  assert.throws(() => normalizeRequests([{ date: '2027-01-09', start: '8시' }], PREF), ConfigError);
  assert.throws(() => normalizeRequests([{ date: '2027-01-09', start: '08:00', courts: [13] }], PREF), ConfigError);
  assert.throws(() => normalizeRequests([], PREF), ConfigError);
});

test('--req 문자열 해석', () => {
  const r = parseReqString('2027-01-09 08:00,10:00 5,6 x2');
  assert.deepEqual(r, { date: '2027-01-09', start: ['08:00', '10:00'], courts: [5, 6], count: 2 });
  const [n] = normalizeRequests([parseReqString('2027-01-09 8:00 any')], PREF);
  assert.deepEqual(n.slots, [{ start: '08:00' }]);
  assert.equal(n.courtsAny, true);
});

test('오픈 시각 계산 (매월 18일 09:00 KST)', () => {
  const at = computeOpenAt('auto', kstToMs(2026, 12, 17, 20, 0, 0));
  assert.equal(fmtKST(at), '2026-12-18 09:00:00');
  assert.equal(openedMonth(at), '2027-01');
  assert.equal(fmtKST(computeOpenAt('auto', kstToMs(2026, 12, 18, 8, 59))), '2026-12-18 09:00:00');
  assert.equal(fmtKST(computeOpenAt('auto', kstToMs(2026, 12, 19, 0, 0))), '2027-01-18 09:00:00');
  assert.equal(fmtKST(parseKST('2027-01-18 09:00')), '2027-01-18 09:00:00');
});

test('사이트 메시지 분류', () => {
  assert.equal(classifyMessage('자동입력 방지 문구를 입력하세요.'), 'captcha');
  assert.equal(classifyMessage('로그인을 하셔야만 이용가능합니다.'), 'login');
  assert.equal(classifyMessage('연속된 시간을 선택해주세요.'), 'consecutive');
  assert.equal(classifyMessage('참가인원을 입력하세요.'), 'validation');
});

test('예약 목록에서 해당 예약 찾기 (취소 건 제외)', () => {
  const cand = { date: '2026-12-29', place: '25', start: '06:00' };
  const list = [
    { rent_no: '1', rent_date: '2026-12-29', rent_time: '06:00 ~ 08:00', place_cd: '25', state_cd: '40' },
    { rent_no: '2', rent_date: '2026-12-29', rent_time: '06:00 ~ 08:00', place_cd: '25', state_cd: '10' },
  ];
  assert.equal(findReservation(list, cand).rent_no, '2');
  assert.equal(findReservation(list.slice(0, 1), cand), undefined);
});

const rent = (place, time, o = {}) => ({ rent_no: 'R', rent_date: '2027-02-13', rent_time: time, place_cd: String(place), state_cd: '10', ...o });

test('이미 신청한 면 수: 취소·다른 날짜·다른 시간은 세지 않고, 이어진 시간은 겹치면 센다', () => {
  const n = (item, rents) => countBooked(normalizeRequests([{ date: '2027-02-13', ...item }], PREF), rents).get('1');
  assert.equal(n({ start: '09:00', count: 2 }, [rent(29, '09:00 ~ 11:00')]), 1);
  assert.equal(n({ start: '09:00' }, [rent(29, '09:00 ~ 11:00'), rent(30, '09:00 ~ 11:00')]), 1);
  assert.equal(n({ start: '09:00' }, [rent(29, '09:00 ~ 11:00', { state_cd: '40' })]), 0);
  assert.equal(n({ start: '09:00' }, [rent(29, '09:00 ~ 11:00', { rent_date: '2027-02-20' })]), 0);
  assert.equal(n({ start: '11:00' }, [rent(29, '09:00 ~ 11:00')]), 0);
  assert.equal(n({ start: ['09:00', '11:00'] }, [rent(29, '09:00 ~ 13:00')]), 1);
  assert.equal(n({ start: '11:00' }, [rent(29, '09:00 ~ 13:00')]), 1);
  assert.equal(n({ start: '09:00', courts: [6] }, [rent(29, '09:00 ~ 11:00')]), 0);
});

test('같은 시간 요청이 둘이면 예약 하나를 한 번만 센다', () => {
  const reqs = normalizeRequests([{ date: '2027-02-13', start: '09:00' }, { date: '2027-02-13', start: '09:00' }], PREF);
  assert.deepEqual([...countBooked(reqs, [rent(29, '09:00 ~ 11:00')]).values()], [1, 0]);
});

test('원하는 면 수를 모두 신청한 항목만 목록에서 뺀다', () => {
  const list = [
    { date: '2027-02-13', start: '09:00', count: 2 },
    { date: '2027-02-14', start: '09:00', count: 2 },
    { date: '2027-02-20', start: '09:00' },
    { date: '2027-02-21', start: ['09:00', '13:00'], sameCourt: false },
  ];
  const reqs = normalizeRequests(list, PREF);
  const r = (i, status) => ({ req: reqs[i], status });
  const file = JSON.parse(JSON.stringify(list));
  const left = removeFinished(file, [r(0, 'booked'), r(0, 'success'), r(1, 'success'), r(1, 'none'), r(2, 'dry-run'), r(3, 'success'), r(4, 'none')]);
  assert.deepEqual(left.map((x) => x.date), ['2027-02-14', '2027-02-20', '2027-02-21']);
  assert.equal(left[0].count, 2);
});

test('신청을 받지 않는 달력 상태', () => {
  assert.deepEqual(['예약불가', '마감', '휴관일', '예약가능', '예약완료', undefined].map(isClosedState), [true, true, true, false, false, false]);
});
