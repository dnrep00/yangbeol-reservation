// KST 시각 계산 유틸 (외부 라이브러리 없이)
const KST = 9 * 3600 * 1000;

export function kstParts(ms) {
  const d = new Date(ms + KST);
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds(), ms: d.getUTCMilliseconds(),
  };
}

export function kstToMs(y, m, d, hh = 0, mm = 0, ss = 0) {
  return Date.UTC(y, m - 1, d, hh, mm, ss) - KST;
}

const p2 = (n) => String(n).padStart(2, '0');

export function fmtKST(ms, withMs = false) {
  const p = kstParts(ms);
  const base = `${p.y}-${p2(p.m)}-${p2(p.d)} ${p2(p.hh)}:${p2(p.mm)}:${p2(p.ss)}`;
  return withMs ? `${base}.${String(p.ms).padStart(3, '0')}` : base;
}

/** "2027-01-18 09:00" 처럼 시간대 표시가 없으면 KST로 해석 */
export function parseKST(s) {
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return Date.parse(s);
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return NaN;
  return kstToMs(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0));
}

/**
 * 오픈 시각 계산. auto = 매월 18일 09:00 KST.
 * 오늘이 18일 이하이면 이번 달 18일, 지났으면 다음 달 18일.
 */
export function computeOpenAt(openAt, nowMs) {
  if (openAt && openAt !== 'auto') return parseKST(openAt);
  const p = kstParts(nowMs);
  if (p.d <= 18) return kstToMs(p.y, p.m, 18, 9, 0, 0);
  const ny = p.m === 12 ? p.y + 1 : p.y;
  const nm = p.m === 12 ? 1 : p.m + 1;
  return kstToMs(ny, nm, 18, 9, 0, 0);
}

/** 오픈되는 달 ("YYYY-MM") = 오픈 시각의 다음 달 */
export function openedMonth(openAtMs) {
  const p = kstParts(openAtMs);
  const y = p.m === 12 ? p.y + 1 : p.y;
  const m = p.m === 12 ? 1 : p.m + 1;
  return `${y}-${p2(m)}`;
}

/** KST 날짜 문자열 "YYYY-MM-DD" */
export function kstDate(ms) {
  const p = kstParts(ms);
  return `${p.y}-${p2(p.m)}-${p2(p.d)}`;
}

/** "YYYY-MM"에 n달 더하기 */
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${p2((t % 12) + 1)}`;
}

/**
 * 지금 시점의 예약 달력 정보.
 * nextOpenAt: 다음 오픈 시각, targetMonth: 그때 열리는 달, openMonth: 이미 열려 있는 마지막 달
 */
export function bookingWindow(nowMs, openAt = 'auto') {
  const nextOpenAt = computeOpenAt(openAt, nowMs);
  const targetMonth = openedMonth(nextOpenAt);
  return { now: nowMs, today: kstDate(nowMs), nextOpenAt, targetMonth, openMonth: addMonths(targetMonth, -1) };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
