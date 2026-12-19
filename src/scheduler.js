// 서버 시각 동기화, 오픈 대기, 오픈 확인
import { fmtKST, sleep } from './time.js';

/**
 * 서버 Date 헤더의 초가 바뀌는 순간을 잡아 로컬 시계와의 차이를 구한다.
 * @returns {{offset:number, precisionMs:number}}  서버시각 ≈ Date.now() + offset
 */
export async function measureServerOffset(api, log) {
  let prev = null;
  let last = null;
  for (let i = 0; i < 40; i++) {
    const t0 = Date.now();
    let sec;
    try {
      sec = await api.serverDate();
    } catch {
      await sleep(200);
      continue;
    }
    const t1 = Date.now();
    if (Number.isNaN(sec)) break;
    const mid = (t0 + t1) / 2;
    if (prev && sec > prev.sec) {
      const boundary = (prev.mid + mid) / 2; // 이 순간 서버는 sec.000
      const offset = Math.round(sec - boundary);
      const precisionMs = Math.round((mid - prev.mid) / 2 + (t1 - t0) / 2);
      log.info(`서버 시각 동기화: 차이 ${offset}ms (오차 ±${precisionMs}ms)`);
      return { offset, precisionMs };
    }
    prev = { sec, mid };
    last = { sec, mid };
    await sleep(40);
  }
  if (last) {
    const offset = Math.round(last.sec + 500 - last.mid);
    log.warn(`서버 시각을 정밀하게 맞추지 못했습니다. 차이 ${offset}ms (오차 ±600ms)`);
    return { offset, precisionMs: 600 };
  }
  log.warn('서버 시각을 가져오지 못해 로컬 시계를 사용합니다.');
  return { offset: 0, precisionMs: NaN };
}

export const serverNow = (offset) => Date.now() + offset;

/** 서버 기준 targetMs까지 대기하며 남은 시간을 표시 */
export async function sleepUntil(targetMs, offset, { log, label = '대기', quiet = false, signal } = {}) {
  let lastPrint = 0;
  for (;;) {
    if (signal?.aborted) return;
    const remain = targetMs - serverNow(offset);
    if (remain <= 0) return;
    const now = Date.now();
    if (!quiet && (now - lastPrint >= (remain > 60000 ? 30000 : remain > 10000 ? 5000 : 1000))) {
      lastPrint = now;
      const s = Math.ceil(remain / 1000);
      const txt = s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
      process.stdout.write(`\r${label}: ${txt} 남음 (목표 ${fmtKST(targetMs)})      `);
    }
    await sleep(remain > 5000 ? Math.min(1000, remain - 4000) : remain > 300 ? 50 : Math.min(5, remain));
  }
}

/**
 * 오픈 확인: 요청 날짜의 달력 상태가 "예약불가"가 아니게 될 때까지 짧게 반복 조회.
 * (오픈 전에는 state_nm "예약불가", 시간표는 이미 use_yn N으로 보이므로 시간표로는 판단 불가)
 */
export async function waitForOpen(api, date, { log, maxSeconds = 60, place = '25', signal }) {
  const end = Date.now() + maxSeconds * 1000;
  let n = 0;
  while (Date.now() < end) {
    if (signal?.aborted) return false;
    n++;
    try {
      const rows = await api.monthState(date, place);
      const r = rows.find((x) => x.date === date);
      if (r && r.state_nm !== '예약불가') {
        log.ok(`예약 오픈 확인 (${date}: ${r.state_nm}, 조회 ${n}회)`);
        return true;
      }
      if (n === 1 || n % 10 === 0) log.info(`아직 열리지 않음 (${date}: ${r ? r.state_nm : '정보 없음'})`);
    } catch (e) {
      log.warn(`오픈 확인 조회 실패: ${e.message}`);
    }
    await sleep(700);
  }
  return false;
}
