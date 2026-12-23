// 예약 사이트 상수와 조회 전용 REST API.
// 조회 API만 직접 호출한다. 신청/검증 흐름은 반드시 브라우저 화면에서 사이트 JS를 거친다.

export const BASE = 'https://gjcenter.gjcs.or.kr';
export const CENTER = 'GJCS03'; // 시민체육관&양벌 테니스 돔
export const PART = '10'; // 양벌 테니스 돔 대관
export const RENT_TYPE = '1001'; // 체육경기
export const LOGIN_URL = `${BASE}/fmcs/18`;
export const COURTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export const courtToPlace = (court) => String(24 + Number(court));
export const placeToCourt = (place) => Number(place) - 24;
export const compactDate = (date) => date.replaceAll('-', '');

export function timePageUrl(date, place) {
  return `${BASE}/fmcs/3?facilities_type=T&base_date=${compactDate(date)}&rent_type=${RENT_TYPE}&center=${CENTER}&part=${PART}&place=${place}`;
}

export const takenKey = (date, place, timeNo) => `${date}|${place}|${timeNo}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {import('playwright').APIRequestContext} request 브라우저 컨텍스트의 request (쿠키 공유)
 */
export function createApi(request) {
  const headers = {
    'X-Requested-With': 'XMLHttpRequest',
    Referer: `${BASE}/fmcs/3?facilities_type=T`,
  };

  async function getText(pathAndQuery, { timeout = 8000, retries = 2 } = {}) {
    let lastErr;
    for (let i = 0; i <= retries; i++) {
      try {
        const res = await request.get(BASE + pathAndQuery, { headers, timeout });
        if (!res.ok()) throw new Error(`HTTP ${res.status()} ${pathAndQuery.split('?')[0]}`);
        return { text: await res.text(), headers: res.headers() };
      } catch (e) {
        lastErr = e;
        if (i < retries) await sleep(400);
      }
    }
    throw lastErr;
  }

  async function getJson(pathAndQuery, opts) {
    const { text } = await getText(pathAndQuery, opts);
    return JSON.parse(text.trim());
  }

  const q = (obj) => new URLSearchParams(obj).toString();

  return {
    /** 로그인 여부 */
    async checkLogin() {
      const j = await getJson(`/tools/check_login.jsp?_=${Date.now()}`, { retries: 1 });
      return j.ISLOGIN === true;
    },

    /** 하루 시간표. 개인정보(detail)는 버린다. */
    async timeTable(date, place) {
      const rows = await getJson(
        `/rest/facilities/place_time_state_list?${q({
          company_code: CENTER, part_code: PART, place_code: place,
          base_date: compactDate(date), rent_type: RENT_TYPE, mem_no: '',
        })}`,
      );
      return rows.map((r) => ({
        time_no: String(r.time_no),
        time_nm: r.time_nm,
        start: r.start_time,
        end: r.end_time,
        available: r.use_yn === 'N',
        amount: Number(r.rent_amt) || 0,
      }));
    },

    /** 월 달력 상태 (base_date가 속한 달 + 앞뒤 며칠) */
    async monthState(date, place) {
      const rows = await getJson(
        `/rest/facilities/place_month_state_list?${q({
          company_code: CENTER, part_code: PART, place_code: place,
          base_date: compactDate(date), rent_type: RENT_TYPE, mem_no: '',
        })}`,
      );
      return rows.map((r) => ({ date: r.date, state_cd: String(r.state_cd), state_nm: r.state_nm }));
    },

    /** 코트 목록 (코드표 검증용) */
    async places() {
      const rows = await getJson(`/rest/common/place?${q({ company_code: CENTER, group_cd: '', part_code: PART })}`);
      return rows;
    },

    /** 내 예약 목록 (type 빈 값 = 전체) */
    async rentList(memNo, pageSize = 50) {
      const j = await getJson(
        `/rest/facilities/rent_list?${q({
          company_code: CENTER, mem_no: memNo, type: '', page: 1, page_size: pageSize, call_date: Date.now(),
        })}`,
      );
      return (j.result_values || []).map((v) => ({
        rent_no: String(v.rent_no),
        rent_date: v.rent_date,
        rent_time: v.rent_time,
        place_cd: String(v.place_cd),
        place_nm: v.place_nm,
        state_cd: String(v.state_cd),
        state_nm: v.state_nm,
        sale_amt: v.sale_amt,
      }));
    },

    /** 결제 기한 안내 문구 */
    async payNotice() {
      const j = await getJson(`/rest/facilities/rent_pay_delay_message?${q({ company_code: CENTER })}`);
      return j.message || j.description || '';
    },

    /** 서버 Date 헤더 (시각 동기화용) */
    async serverDate() {
      const { headers: h } = await getText(`/tools/check_login.jsp?_=${Date.now()}`, { retries: 0, timeout: 5000 });
      return h['date'] ? Date.parse(h['date']) : NaN;
    },
  };
}

/** rent_list에서 후보에 해당하는 유효(취소 아님) 예약 찾기 */
export function findReservation(list, cand) {
  return list.find(
    (v) =>
      v.rent_date === cand.date &&
      v.place_cd === String(cand.place) &&
      v.state_cd !== '40' &&
      String(v.rent_time || '').startsWith(cand.start),
  );
}

/** 지금 신청을 받지 않는 날의 달력 상태. 시간표는 이런 날에도 빈자리로 나온다 */
export const isClosedState = (state) => /예약불가|마감|휴관/.test(state || '');
