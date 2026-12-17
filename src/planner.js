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

/** 요청 항목의 사람이 읽는 설명 */
export function describeRequest(req) {
  const slots = req.slots.map((s) => s.start || s.part).join('+');
  const courts = req.courtsAny ? '아무 코트' : `${req.courts.join(',')}번`;
  return `${req.date} ${slots} ${courts}${req.count > 1 ? ` ×${req.count}` : ''}`;
}
