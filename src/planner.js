// 예약 희망 항목 → 예약 후보(코트, time_no 목록) 매칭. 순수 함수만 둔다.
import { courtToPlace, takenKey } from './site.js';

/**
 * @param {object} req  정규화된 요청 { id, date, slots:[{start}|{part}], courts:[..] }
 * @param {Map<number, Array>} tablesByCourt  코트번호 → timeTable() 결과
 * @param {Set<string>} taken  이미 확보했거나 시도해서 실패한 takenKey 집합
 * @returns 코트 선호 순서대로 정렬된 후보 목록
 */
export function findCandidates(req, tablesByCourt, taken = new Set()) {
  const out = [];
  for (const court of req.courts) {
    const slots = tablesByCourt.get(court);
    if (!slots || slots.length === 0) continue;
    const place = courtToPlace(court);

    const idxs = req.slots.map((s) =>
      // 주말 회차명은 "1부(주말)" 형태라 "1부"로도 매칭한다
      slots.findIndex((x) => (s.start ? x.start === s.start : x.time_nm === s.part || String(x.time_nm).startsWith(`${s.part}(`))),
    );
    if (idxs.some((i) => i < 0)) continue;

    const sorted = [...new Set(idxs)].sort((a, b) => a - b);
    if (sorted.length !== idxs.length) continue; // 같은 회차 중복 지정
    // 사이트는 표에서 연속된 행만 함께 신청할 수 있다
    if (sorted.some((v, i) => i > 0 && v !== sorted[i - 1] + 1)) continue;

    const chosen = sorted.map((i) => slots[i]);
    if (chosen.some((x) => !x.available || taken.has(takenKey(req.date, place, x.time_no)))) continue;

    out.push({
      reqId: req.id,
      date: req.date,
      court,
      place,
      timeNos: chosen.map((x) => x.time_no),
      start: chosen[0].start,
      end: chosen[chosen.length - 1].end,
      label: `${chosen.map((x) => x.time_nm).join('+')} ${chosen[0].start}~${chosen[chosen.length - 1].end}`,
      amount: chosen.reduce((s, x) => s + (x.amount || 0), 0),
    });
  }
  return out;
}

/**
 * 요청마다 이미 신청해 둔 면 수를 센다 (같은 날짜에 시간이 겹치는 취소되지 않은 예약).
 * 코트를 직접 고른 요청은 그 코트만 센다. 한 예약을 같은 시간의 두 요청에 겹쳐 세지 않는다.
 * @param {Array} requests  정규화된 요청 (slots에 start가 있어야 한다)
 * @param {Array} rents  api.rentList() 결과
 * @returns {Map<string, number>} 요청 id → 신청해 둔 면 수 (요청한 면 수를 넘지 않음)
 */
export function countBooked(requests, rents) {
  const used = new Set();
  const out = new Map();
  for (const req of requests) {
    const starts = req.slots.map((s) => s.start).filter(Boolean);
    const places = new Set();
    for (const v of rents) {
      if (v.rent_date !== req.date || v.state_cd === '40') continue;
      if (!req.courtsAny && !req.courts.some((c) => courtToPlace(c) === v.place_cd)) continue;
      const [from, to] = String(v.rent_time || '').match(/\d{2}:\d{2}/g) || [];
      if (from && starts.some((st) => st === from || (to && st >= from && st < to))) places.add(v.place_cd);
    }
    let n = 0;
    for (const p of places) {
      const keys = starts.map((st) => `${req.date}|${st}|${p}`);
      if (n >= req.count || keys.some((k) => used.has(k))) continue;
      keys.forEach((k) => used.add(k));
      n++;
    }
    out.set(req.id, n);
  }
  return out;
}

/**
 * 원하는 면 수를 모두 신청한 항목을 목록에서 뺀다. 일부만 신청한 항목은 그대로 둔다
 * (면 수는 "모두 몇 면"이라는 뜻이고, 다음 실행 때 이미 신청한 만큼 빼고 시도한다).
 * @param {Array} list  requests.json 내용
 * @param {Array} results  runAll() 결과
 */
export function removeFinished(list, results) {
  const need = new Map(); // 원본 항목 → 요청 id별 남은 면 수
  for (const { req, status } of results) {
    if (!req.raw) continue;
    if (!need.has(req.raw)) need.set(req.raw, new Map());
    const m = need.get(req.raw);
    if (!m.has(req.id)) m.set(req.id, req.count);
    if (status === 'success' || status === 'booked') m.set(req.id, m.get(req.id) - 1);
  }
  const left = [...list];
  for (const [raw, m] of need) {
    if ([...m.values()].some((n) => n > 0)) continue;
    const i = left.findIndex((r) => JSON.stringify(r) === JSON.stringify(raw));
    if (i >= 0) left.splice(i, 1);
  }
  return left;
}

/** 요청 항목의 사람이 읽는 설명 */
export function describeRequest(req) {
  const slots = req.slots.map((s) => s.start || s.part).join('+');
  const courts = req.courtsAny ? '아무 코트' : `${req.courts.join(',')}번`;
  return `${req.date} ${slots} ${courts}${req.count > 1 ? ` ×${req.count}` : ''}`;
}
