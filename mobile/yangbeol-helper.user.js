// ==UserScript==
// @name         양벌 테니스 예약 도우미 (시험판)
// @namespace    https://github.com/dnrep00/yangbeol-reservation
// @version      0.2.4
// @description  예약 사이트에서 빈 코트 찾기, 시간 체크, 신청서 입력을 도와줍니다. 캡차와 제출은 사람이 합니다.
// @match        https://gjcenter.gjcs.or.kr/*
// @run-at       document-end
// @grant        none
// @updateURL    https://raw.githubusercontent.com/dnrep00/yangbeol-reservation/main/mobile/yangbeol-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/dnrep00/yangbeol-reservation/main/mobile/yangbeol-helper.user.js
// @noframes
// ==/UserScript==

// - 캡차는 사람이 직접 입력한다. 자동으로 풀지 않는다.
// - 아이디/비밀번호를 읽거나 저장하지 않는다. 로그인은 사람이 사이트에서 직접 한다.
// - 저장하는 것은 예약 희망 목록과 인원·목적뿐이고, 이 브라우저 안에만 남는다. 사이트에 새로 들어오면 이어서 쓸지 지울지 묻는다.
// - 제출은 사람이 캡차를 넣고 버튼을 눌렀을 때만 한 번 한다. 결과가 불확실하면 다시 제출하지 않고 예약 목록부터 확인한다.
// - 시험 모드에서는 도우미가 연 신청서의 제출을 막는다.
// - @name은 바꾸지 않는다. Userscripts 앱이 이름으로 같은 스크립트인지 판단한다.
(function () {
  'use strict';
  if (window.top !== window.self || window.__ybHelper) return;
  window.__ybHelper = true;

  const VERSION = '0.2.4';
  const CENTER = 'GJCS03';
  const PART = '10';
  const RENT_TYPE = '1001';
  const COURTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const HOME = '/fmcs/3?facilities_type=T';
  const RUN_MAX_AGE = 60 * 60e3; // 이보다 오래된 실행 기록은 버린다

  // ── 저장 ──
  const load = (st, k, d) => {
    try {
      return JSON.parse(st.getItem(k)) ?? d;
    } catch {
      return d;
    }
  };
  const DEFAULTS = { list: [], courts: [], fallback: true, users: 4, purpose: '테니스 운동' };
  const cfg = Object.assign({}, DEFAULTS, load(localStorage, 'ybm_cfg', {}));
  const saveCfg = () => localStorage.setItem('ybm_cfg', JSON.stringify(cfg));
  {
    // 지난 날짜는 목록에서 뺀다
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const left = cfg.list.filter((it) => it.date >= today);
    if (left.length !== cfg.list.length) {
      cfg.list = left;
      saveCfg();
    }
  }
  let run = load(sessionStorage, 'ybm_run', null); // 화면이 바뀌어도 이어서 하기 위한 진행 상태
  if (run && Date.now() - run.savedAt > RUN_MAX_AGE) run = null;
  const clearCfg = () => {
    Object.assign(cfg, DEFAULTS, { list: [], courts: [] });
    localStorage.removeItem('ybm_cfg');
  };
  // 사이트 밖에서 새로 들어온 경우(주소 입력, 즐겨찾기, 링크)에만 이전 일정을 어떻게 할지 묻는다.
  // 로그인하고 돌아오거나 새로고침한 경우, 예약이 진행 중인 경우에는 묻지 않는다.
  // 답하기 전에 다른 화면에 다녀와도 다시 물을 수 있게 표시를 남긴다.
  if (performance.getEntriesByType('navigation')[0]?.type === 'navigate' && !document.referrer.startsWith(location.origin) && (!run || run.status === 'done')) {
    run = null;
    sessionStorage.removeItem('ybm_run');
    if (cfg.list.length) sessionStorage.setItem('ybm_ask', '1');
    else clearCfg();
  }
  const saveRun = () => {
    if (run) sessionStorage.setItem('ybm_run', JSON.stringify({ ...run, savedAt: Date.now() }));
    else sessionStorage.removeItem('ybm_run');
  };

  // ── 유틸 ──
  /** 화면 다시 읽기. reload()는 제출 결과 화면에서 신청을 한 번 더 보낼 수 있어 쓰지 않는다 */
  const refresh = () => location.replace(location.pathname + location.search);
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  const dateLabel = (d) => `${+d.slice(5, 7)}/${+d.slice(8)} (${DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]})`;
  const compact = (d) => d.replaceAll('-', '');
  const placeOf = (court) => String(24 + court);
  const keyOf = (date, court, no) => `${date}|${court}|${no}`;
  const shortName = (n) => String(n).replace('(주말)', '');
  const KST = 9 * 3600e3;
  const todayKst = () => new Date(Date.now() + KST).toISOString().slice(0, 10);

  /** 다음 오픈(매월 18일 09:00 KST)과 그때 열리는 달("YYYY-MM") */
  function nextOpening() {
    const d = new Date(Date.now() + KST);
    const at = (m) => Date.UTC(d.getUTCFullYear(), m, 18, 9) - KST;
    let m = d.getUTCMonth();
    if (Date.now() >= at(m)) m++;
    return { openAt: at(m), month: new Date(Date.UTC(d.getUTCFullYear(), m + 1, 1)).toISOString().slice(0, 7) };
  }
  const isPending = (date) => date.slice(0, 7) === nextOpening().month;
  const openLabel = (ms) => `${dateLabel(new Date(ms + KST).toISOString().slice(0, 10))} 09:00`;

  // ── 조회 (사이트가 화면을 그릴 때 쓰는 조회 주소와 같다) ──
  async function getJson(path) {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(path, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return JSON.parse((await res.text()).trim());
      } catch (e) {
        last = e;
        await sleep(400);
      }
    }
    throw last;
  }
  const query = (date, court) =>
    new URLSearchParams({ company_code: CENTER, part_code: PART, place_code: placeOf(court), base_date: compact(date), rent_type: RENT_TYPE, mem_no: '' });
  const isLoggedIn = async () => (await getJson(`/tools/check_login.jsp?_=${Date.now()}`)).ISLOGIN === true;
  const timeTable = async (date, court) =>
    (await getJson(`/rest/facilities/place_time_state_list?${query(date, court)}`)).map((r) => ({
      no: String(r.time_no), name: r.time_nm, start: r.start_time, end: r.end_time, free: r.use_yn === 'N',
    }));
  const dayState = async (date) =>
    (await getJson(`/rest/facilities/place_month_state_list?${query(date, 1)}`)).find((r) => r.date === date)?.state_nm || '';

  /** 사이트가 화면에 넣어 둔 회원번호. 예약 목록 조회에만 쓰고 저장하지 않는다 */
  const MEM_RE = /\bMEM_NO\s*=\s*['"]([^'"]+)['"]/;
  async function memNo() {
    const here = String(window.MEM_NO || '') || [...document.scripts].map((x) => MEM_RE.exec(x.textContent)?.[1]).find(Boolean) || document.querySelector('#writeForm [name="mem_no"]')?.value;
    if (here) return here;
    // 오류 화면처럼 회원번호가 없는 곳에서는 예약 화면을 불러와 찾는다
    const res = await fetch(HOME, { credentials: 'same-origin', cache: 'no-store' });
    return MEM_RE.exec(await res.text())?.[1] || '';
  }
  /** 내 예약 목록 (취소된 것 제외). 조회할 수 없으면 오류를 낸다 */
  async function myRents() {
    const no = await memNo();
    if (!no) throw new Error('회원번호를 찾지 못함');
    const q = new URLSearchParams({ company_code: CENTER, mem_no: no, type: '', page: '1', page_size: '50', call_date: String(Date.now()) });
    const r = await getJson(`/rest/facilities/rent_list?${q}`);
    if (!Array.isArray(r.result_values)) throw new Error('예약 목록 형식이 다름');
    return r.result_values.filter((v) => v.state_cd !== '40');
  }
  const sameRent = (v, c, start) => v.rent_date === c.date && String(v.place_cd) === placeOf(c.court) && String(v.rent_time || '').startsWith(start);

  /** 서버 시각 - 기기 시각(ms). Date 헤더의 초가 바뀌는 순간을 잡는다 */
  async function serverOffset() {
    let prev = null;
    let rough = 0;
    for (let i = 0; i < 40; i++) {
      const t0 = Date.now();
      try {
        const res = await fetch(`/tools/check_login.jsp?_=${t0}`, { credentials: 'same-origin', cache: 'no-store' });
        const sec = Date.parse(res.headers.get('Date'));
        if (Number.isNaN(sec)) return 0;
        const mid = (t0 + Date.now()) / 2;
        if (prev && sec > prev.sec) return Math.round(sec - (prev.mid + mid) / 2);
        prev = { sec, mid };
        rough = Math.round(sec + 500 - mid);
      } catch {
        await sleep(200);
      }
      await sleep(40);
    }
    return rough;
  }

  const timeUrl = (c) =>
    `/fmcs/3?facilities_type=T&base_date=${compact(c.date)}&rent_type=${RENT_TYPE}&center=${CENTER}&part=${PART}&place=${placeOf(c.court)}`;

  // ── 사이트 알림창 ──
  // 도우미가 진행 중일 때만 알림 문구를 가로채 다음 행동을 정한다. 평소에는 원래대로 뜬다.
  let onAlert = null;
  const origAlert = window.alert.bind(window);
  const origConfirm = window.confirm.bind(window);
  window.alert = (m) => (onAlert ? onAlert(String(m)) : origAlert(m));
  window.confirm = (m) => {
    if (!onAlert) return origConfirm(m);
    const no = /로그인|취소/.test(m);
    if (no) onAlert(String(m));
    return !no;
  };
  function classify(m) {
    if (/로그인/.test(m)) return 'login';
    if (/자동입력|입력문자|방지 문|보안문자/.test(m)) return 'captcha';
    if (/초과|한도|횟수|제한/.test(m)) return 'limit';
    if (/입력하세요|선택하세요|동의하세요|연속된 시간|신청시간이 없습니다|오류가 발생|잠시/.test(m)) return 'check';
    return 'rejected';
  }

  // ── 시험 모드 안전장치: 도우미가 연 신청서는 제출하지 못하게 막는다 ──
  const isWritePage = () => new URLSearchParams(location.search).get('action') === 'write';
  const isReal = () => run?.mode === 'real';
  const isGuarded = () => isWritePage() && ((!!run && !isReal()) || sessionStorage.getItem('ybm_form') === location.href);
  const blockSubmit = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    toast('시험 모드라 제출을 막았습니다.');
  };
  window.addEventListener('submit', (e) => isGuarded() && e.target.id === 'writeForm' && blockSubmit(e), true);
  window.addEventListener('click', (e) => {
    if (!e.target.closest?.('#writeForm button[type="submit"], #writeForm input[type="submit"], #writeForm input[type="image"]')) return;
    if (isGuarded()) return blockSubmit(e);
    // 실제 예약 중에 사이트의 [시설예약신청]을 직접 눌러도 도우미의 제출 순서를 따른다
    if (e.isTrusted && isReal() && run.status === 'running' && isWritePage()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      submitForm();
    }
  }, true);

  // ── 화면 (사이트 CSS와 섞이지 않게 shadow DOM 사용) ──
  const host = document.createElement('div');
  host.id = 'yb-helper';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    :host{all:initial}
    *{box-sizing:border-box;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif}
    .fab,.panel,.bar,.toast{position:fixed;z-index:2147483647;color:#1b1b1b;-webkit-text-size-adjust:100%}
    .fab{right:14px;bottom:calc(18px + env(safe-area-inset-bottom));background:#1f5fc4;color:#fff;border:0;border-radius:24px;padding:13px 18px;font-size:16px;font-weight:600}
    .panel{left:0;right:0;bottom:0;max-height:82vh;overflow:auto;background:#fff;border-top:3px solid #1f5fc4;border-radius:16px 16px 0 0;padding:14px 16px calc(18px + env(safe-area-inset-bottom));font-size:15px;line-height:1.5}
    .bar{left:0;right:0;top:0;background:#e8f0fd;border-bottom:2px solid #1f5fc4;padding:calc(8px + env(safe-area-inset-top)) 12px 8px;font-size:15px;line-height:1.45}
    @media(min-width:700px){.panel{left:auto;right:16px;width:440px;border:2px solid #1f5fc4;border-bottom:0}}
    .bar.warn{background:#fff3d6;border-color:#b57a00}
    .bar.ok{background:#e4f4e6;border-color:#2c7a3a}
    .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}
    .sp{flex:1}
    h2{font-size:18px;margin:0}h3{font-size:15px;margin:16px 0 6px}
    button{font-size:15px;border:1px solid #b9b9b9;background:#fff;color:#1b1b1b;border-radius:10px;padding:9px 13px;min-height:42px}
    button.pri{background:#1f5fc4;border-color:#1f5fc4;color:#fff;font-weight:600}
    button.on{background:#e8f0fd;border-color:#1f5fc4;color:#17489a;font-weight:600}
    button.x{border:0;padding:6px 10px}
    .courts{display:grid;grid-template-columns:repeat(6,1fr);gap:6px}.courts button{padding:6px 0}
    .courts small{color:#17489a;margin-left:2px}
    input{font-size:16px;border:1px solid #b9b9b9;border-radius:10px;padding:8px 10px;min-height:42px;background:#fff;color:#1b1b1b}
    input[type=number]{width:72px}
    .li{display:flex;gap:8px;align-items:center;border-top:1px solid #e2e2e2;padding:7px 0}
    .mut{color:#5c5c5c;font-size:13px}.err{color:#a52222}.tag{display:inline-block;white-space:nowrap;background:#fff3d6;color:#7a5200;border-radius:6px;padding:2px 7px;font-size:12px}
    .tag.no{background:#fbe3e3;color:#a52222}
    button:disabled{opacity:.45}
    .big{font-size:32px;font-weight:600;font-variant-numeric:tabular-nums;text-align:center;margin:8px 0}
    .toast{left:50%;transform:translateX(-50%);top:45%;background:#222;color:#fff;padding:12px 18px;border-radius:10px;font-size:16px;width:max-content;max-width:88vw}
  </style><div id="ui"></div><div id="toast"></div>`;
  const ui = root.getElementById('ui');
  const $ = (s) => root.querySelector(s);
  let toastTimer;
  function toast(t) {
    const el = root.getElementById('toast');
    el.innerHTML = `<div class="toast">${esc(t)}</div>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.innerHTML = ''), 2600);
  }

  /** 진행 중 위쪽에 보이는 한 줄 안내. buttons: [[이름, 동작, 강조]] */
  function bar(text, { kind = '', buttons = [], sub = '' } = {}) {
    const n = run ? `${Math.min(run.idx + 1, run.units.length)}/${run.units.length}` : '';
    ui.innerHTML = `<div class="bar ${kind}"><div><b>${n}</b> ${esc(text)} ${isReal() ? '' : '<span class="tag">시험</span>'}</div>${sub ? `<div class="mut">${esc(sub)}</div>` : ''}<div class="row">${buttons
      .map((b, i) => `<button data-i="${i}" class="${b[2] ? 'pri' : ''}">${esc(b[0])}</button>`)
      .join('')}<span class="sp"></span><button data-stop>중지</button></div></div>`;
    ui.querySelectorAll('[data-i]').forEach((el) => (el.onclick = () => buttons[+el.dataset.i][1]()));
    $('[data-stop]').onclick = stop;
  }
  function stop() {
    if (!run) return;
    if (run.stage === 'submitted') record('unknown', '제출 결과를 확인하지 못했습니다. 사이트의 예약 내역을 확인하세요');
    run.status = 'done';
    run.stopped = true;
    saveRun();
    onAlert = null;
    location.replace(HOME); // 돌고 있던 대기·확인을 모두 끝낸다
  }

  // ── ① 설정 화면 ──
  const draft = { date: '', slots: null, picked: [], count: 1, msg: '', editing: null };
  const courtOrder = (it) => {
    const order = it.courts?.length ? it.courts : cfg.courts;
    const fb = it.courts?.length ? it.fallback : cfg.fallback;
    if (!order.length) return COURTS;
    return fb ? [...order, ...COURTS.filter((c) => !order.includes(c))] : order;
  };
  const courtText = (order, fb) => (order.length ? order.join(' → ') + (fb && order.length < 12 ? ' → 나머지' : '') : '1번부터 차례로');
  const courtButtons = (order, attr) =>
    `<div class="courts">${COURTS.map((c) => {
      const k = order.indexOf(c);
      return `<button ${attr}="${c}" class="${k >= 0 ? 'on' : ''}" aria-label="${c}번 코트${k >= 0 ? ` ${k + 1}순위` : ''}">${c}${k >= 0 ? `<small>(${k + 1})</small>` : ''}</button>`;
    }).join('')}</div>`;
  const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  function fab() {
    ui.innerHTML = '<button class="fab">예약 도우미</button>';
    $('.fab').onclick = open;
  }

  /** 설정 화면을 연다. 새로 들어왔고 이전 일정이 있으면 먼저 어떻게 할지 묻는다 */
  function open() {
    if (!sessionStorage.getItem('ybm_ask') || !cfg.list.length) return setup();
    ui.innerHTML = `<div class="panel">
      <div class="row" style="margin:0"><h2>이전에 등록한 일정이 있습니다</h2><span class="sp"></span><button class="x" id="close" aria-label="닫기">✕</button></div>
      ${cfg.list.map((it, i) => `<div class="li"><b>${i + 1}</b><span>${dateLabel(it.date)} ${esc(it.label)}${it.count > 1 ? ` × ${it.count}면` : ''}${isPending(it.date) ? ' <span class="tag">오픈 전</span>' : ''} <span data-closed="${i}"></span></span></div>`).join('')}
      <div class="mut" style="margin-top:8px">코트 순서: ${courtText(cfg.courts, cfg.fallback)}</div>
      <div class="row" style="margin-top:14px"><button id="keep" class="pri" style="flex:1">이어서 쓰기</button></div>
      <div class="row"><button id="clear" style="flex:1">모두 지우고 새로 입력</button></div>
      <div class="mut" style="margin-top:6px">지워도 사이트에 이미 신청한 예약은 취소되지 않습니다.</div>
    </div>`;
    checkClosed();
    const answer = (clear) => {
      sessionStorage.removeItem('ybm_ask');
      if (clear) clearCfg();
      setup();
    };
    $('#close').onclick = fab;
    $('#keep').onclick = () => answer(false);
    $('#clear').onclick = () => answer(true);
  }

  /** 오픈 전이 아닌데 지금 신청을 받지 않는 날짜(예약불가·마감·휴관)를 표시하고, [지금 예약] 건수에서 뺀다 */
  const closed = new Map(); // 날짜 → 신청 불가 여부. 조회하지 못한 날짜는 넣지 않는다
  const isOpened = (it) => !isPending(it.date) && it.date >= todayKst() && !closed.get(it.date);
  function markClosed() {
    cfg.list.forEach((it, i) => {
      const el = $(`[data-closed="${i}"]`);
      if (el) el.innerHTML = !isPending(it.date) && closed.get(it.date) ? '<span class="tag no">신청 불가</span>' : '';
    });
    const n = cfg.list.filter(isOpened).length;
    if ($('#real-now')) $('#real-now').textContent = `이미 열린 날짜 지금 예약 (${n}건)`;
    for (const id of ['#real-now', '#go', '#wait']) if ($(id)) $(id).disabled = !n;
  }
  function checkClosed() {
    markClosed();
    const dates = [...new Set(cfg.list.map((it) => it.date))].filter((d) => !isPending(d) && !closed.has(d));
    dates.forEach(async (d) => {
      const state = await dayState(d).catch(() => '');
      if (!state) return;
      closed.set(d, /예약불가|마감|휴관/.test(state));
      markClosed();
    });
  }

  /** 이미 신청한 시간이 목록에 있으면 표시한다 (다른 기기에서 신청한 것 포함) */
  let mine = null;
  function markBooked() {
    cfg.list.forEach((it, i) => {
      const had = mine?.some((v) => v.rent_date === it.date && it.starts.some((st) => String(v.rent_time || '').startsWith(st)));
      const el = $(`[data-booked="${i}"]`);
      if (el) el.innerHTML = had ? '<span class="tag">이미 신청함</span>' : '';
    });
  }

  function setup() {
    const scroll = $('.panel')?.scrollTop || 0;
    const op = nextOpening();
    const waiting = cfg.list.filter((it) => isPending(it.date)).length;
    const opened = cfg.list.filter(isOpened).length;
    ui.innerHTML = `<div class="panel">
      <div class="row" style="margin:0"><h2>예약 도우미</h2><span class="mut">${VERSION}</span><span class="sp"></span><button class="x" id="close" aria-label="닫기">✕</button></div>
      <h3>날짜와 시간</h3>
      <div class="row"><input type="date" id="date" min="${todayKst()}" max="${lastDate()}" value="${draft.date}" aria-label="이용 날짜"><span class="mut">같은 시간</span><input type="number" id="count" min="1" max="12" value="${draft.count}" aria-label="코트 면 수"><span class="mut">면</span></div>
      <div class="row" id="slots"></div>
      <div class="err" id="msg"></div>
      <div class="row"><button id="add" style="flex:1">+ 목록에 추가</button></div>
      <h3>기본 코트 순서</h3>
      ${courtButtons(cfg.courts, 'data-court')}
      <label class="row"><input type="checkbox" id="fb" style="min-height:0;width:20px;height:20px" ${cfg.fallback ? 'checked' : ''}> 다 차면 나머지 코트도 시도</label>
      <div class="mut">${courtText(cfg.courts, cfg.fallback)}</div>
      <h3>신청서</h3>
      <div class="row"><span class="mut">인원</span><input type="number" id="users" min="2" max="8" value="${cfg.users}"><span class="mut">목적</span><input id="purpose" maxlength="50" style="flex:1;min-width:120px" value="${esc(cfg.purpose)}"></div>
      <h3>예약 목록 <span class="mut">위부터 차례로 진행</span></h3>
      ${cfg.list
        .map(
          (it, i) => `<div class="li"><b>${i + 1}</b><span style="flex:1">${dateLabel(it.date)} ${esc(it.label)}${it.count > 1 ? ` × ${it.count}면` : ''}${isPending(it.date) ? ' <span class="tag">오픈 전</span>' : ''} <span data-closed="${i}"></span> <span data-booked="${i}"></span><br><span class="mut">코트: ${it.courts?.length ? `이 날짜만 ${courtText(it.courts, it.fallback)}` : '기본 순서'}</span></span>
          <button class="x" data-up="${i}" aria-label="위로" ${i ? '' : 'disabled'}>↑</button><button class="x" data-edit="${i}">코트</button><button class="x" data-del="${i}" aria-label="삭제">✕</button></div>
          ${draft.editing === i ? `${courtButtons(it.courts || [], 'data-rc')}<label class="row"><input type="checkbox" id="rfb" style="min-height:0;width:20px;height:20px" ${it.fallback ? 'checked' : ''}> 다 차면 나머지 코트도 시도</label>` : ''}`,
        )
        .join('') || '<div class="mut">아직 없습니다.</div>'}
      <h3>실제 예약</h3>
      <div class="row"><button id="real-wait" class="${waiting ? 'pri' : ''}" style="flex:1" ${waiting ? '' : 'disabled'}>${openLabel(op.openAt)}까지 대기 후 예약 (${waiting}건)</button></div>
      <div class="row"><button id="real-now" class="${opened && !waiting ? 'pri' : ''}" style="flex:1" ${opened ? '' : 'disabled'}>이미 열린 날짜 지금 예약 (${opened}건)</button></div>
      <h3>시험 <span class="mut">제출하지 않음 · 이미 열린 날짜만</span></h3>
      <div class="row"><button id="go" style="flex:1" ${opened ? '' : 'disabled'}>지금 시험</button><button id="wait" style="flex:1" ${opened ? '' : 'disabled'}>1분 대기 시험</button></div>
    </div>`;
    $('.panel').scrollTop = scroll;
    const on = (sel, ev, fn) => ui.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, () => fn(el)));
    const upd = () => { saveCfg(); setup(); };
    on('#close', 'click', fab);
    on('#date', 'change', (el) => pickDate(el.value));
    on('#count', 'change', (el) => (draft.count = Math.min(12, Math.max(1, Math.round(+el.value) || 1))));
    drawSlots();
    checkClosed();
    markBooked();
    if (!mine) {
      mine = [];
      myRents().then((r) => { mine = r; markBooked(); }).catch(() => {}); // 로그인 전이면 표시하지 않는다
    }
    on('#add', 'click', addItem);
    on('[data-court]', 'click', (el) => { cfg.courts = toggle(cfg.courts, +el.dataset.court); upd(); });
    on('#fb', 'change', (el) => { cfg.fallback = el.checked; upd(); });
    on('#users', 'change', (el) => { cfg.users = Math.min(8, Math.max(2, Math.round(+el.value) || 4)); upd(); });
    on('#purpose', 'change', (el) => { cfg.purpose = el.value.trim() || '테니스 운동'; saveCfg(); });
    on('[data-up]', 'click', (el) => { const i = +el.dataset.up; [cfg.list[i - 1], cfg.list[i]] = [cfg.list[i], cfg.list[i - 1]]; draft.editing = null; upd(); });
    on('[data-del]', 'click', (el) => { cfg.list.splice(+el.dataset.del, 1); draft.editing = null; upd(); });
    on('[data-edit]', 'click', (el) => { draft.editing = draft.editing === +el.dataset.edit ? null : +el.dataset.edit; setup(); });
    on('[data-rc]', 'click', (el) => { const it = cfg.list[draft.editing]; it.courts = toggle(it.courts || [], +el.dataset.rc); it.fallback ??= true; upd(); });
    on('#rfb', 'change', (el) => { cfg.list[draft.editing].fallback = el.checked; upd(); });
    on('#go', 'click', () => start('test', 0));
    on('#wait', 'click', () => start('test', 60e3));
    on('#real-now', 'click', () => start('real', 0));
    on('#real-wait', 'click', () => start('real', 'open'));
  }

  /** 고를 수 있는 마지막 날 = 다음에 열리는 달의 말일 */
  const lastDate = () => {
    const [y, m] = nextOpening().month.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  };

  /** 시간 버튼과 안내만 다시 그린다. 날짜 칸을 새로 만들면 아이폰에서 고르던 달력이 닫힌다 */
  function drawSlots(loading) {
    const el = $('#slots');
    if (!el) return;
    el.innerHTML = draft.slots
      ? draft.slots.map((s) => `<button data-slot="${s.start}" class="${draft.picked.includes(s.start) ? 'on' : ''}">${esc(shortName(s.name))} ${s.start.slice(0, 2)}–${s.end.slice(0, 2)}</button>`).join('')
      : `<span class="mut">${loading ? '시간을 불러오는 중…' : draft.msg ? '' : '날짜를 고르면 시간이 나옵니다.'}</span>`;
    $('#msg').textContent = draft.msg;
    el.querySelectorAll('[data-slot]').forEach((b) => (b.onclick = () => {
      draft.picked = toggle(draft.picked, b.dataset.slot);
      draft.msg = '';
      drawSlots();
    }));
  }

  async function pickDate(date) {
    Object.assign(draft, { date, slots: null, picked: [], msg: '' });
    drawSlots(!!date);
    if (!date) return;
    await sleep(250); // 달을 넘기는 중이면 마지막에 고른 날짜만 조회한다
    if (draft.date !== date) return;
    try {
      const [state, slots] = await Promise.all([dayState(date), timeTable(date, 1)]);
      if (draft.date !== date) return;
      if (date < todayKst()) draft.msg = '지난 날짜입니다.';
      else if (state === '휴관일') draft.msg = '휴관일입니다.';
      else if (/예약불가|마감/.test(state) && !isPending(date)) draft.msg = date.slice(0, 7) > nextOpening().month ? '아직 고를 수 없는 달입니다.' : '지금은 신청할 수 없는 날짜입니다. 신청 기간이 아닐 수 있습니다.';
      else if (!slots.length) draft.msg = '이날은 회차 정보가 없습니다.';
      else draft.slots = slots;
    } catch (e) {
      if (draft.date !== date) return;
      draft.msg = `시간을 불러오지 못했습니다 (${e.message})`;
    }
    drawSlots();
  }

  function addItem() {
    if (!draft.slots || !draft.picked.length) {
      draft.msg ||= '날짜와 시간을 먼저 고르세요.';
      return setup();
    }
    const idx = draft.slots.map((s, i) => (draft.picked.includes(s.start) ? i : -1)).filter((i) => i >= 0);
    if (idx.some((v, k) => k && v !== idx[k - 1] + 1)) {
      draft.msg = '이어지는 시간끼리만 함께 고를 수 있습니다.';
      return setup();
    }
    const s = idx.map((i) => draft.slots[i]);
    const starts = s.map((x) => x.start);
    if (cfg.list.some((it) => it.date === draft.date && it.starts.join() === starts.join())) {
      draft.msg = '이미 목록에 있습니다.';
      return setup();
    }
    const label = `${s.map((x) => shortName(x.name)).join('+')} ${s[0].start}–${s[s.length - 1].end}`;
    cfg.list.push({ date: draft.date, starts, label, count: draft.count });
    Object.assign(draft, { picked: [], msg: '', count: 1 });
    saveCfg();
    setup();
  }

  // ── ② 실행 ──
  /** mode: 'real' 실제 예약 | 'test' 제출 안 함.  when: 기다릴 ms | 'open' 다음 오픈 시각까지 */
  let starting = false;
  async function start(mode, when) {
    const waitOpen = when === 'open';
    const list = cfg.list.filter((it) => it.date >= todayKst() && (waitOpen ? isPending(it.date) : isOpened(it)));
    if (!list.length || starting) return;
    starting = true;
    try {
      if (mode === 'real') {
        let dup = '';
        try {
          const mine = await myRents();
          const had = list.filter((it) => mine.some((v) => v.rent_date === it.date && it.starts.some((st) => String(v.rent_time || '').startsWith(st))));
          if (had.length) dup = `\n\n[주의] 이미 신청한 시간이 있습니다. 그대로 하면 한 번 더 신청됩니다.\n${had.map((it) => `${dateLabel(it.date)} ${it.label}`).join('\n')}`;
        } catch {
          /* 로그인 전이면 조회할 수 없다. 로그인은 뒤에서 확인한다 */
        }
        const lines = list.map((it) => `${dateLabel(it.date)} ${it.label}${it.count > 1 ? ` × ${it.count}면` : ''}`).join('\n');
        if (!origConfirm(`실제로 예약을 신청합니다.\n\n${lines}${dup}\n\n시작할까요?`)) return;
      }
      const openAt = waitOpen ? nextOpening().openAt : 0;
      run = {
        mode,
        status: when ? 'waiting' : 'running',
        openAt,
        startAt: waitOpen ? openAt : Date.now() + when,
        units: list.flatMap((it) => Array.from({ length: it.count || 1 }, () => ({ date: it.date, starts: it.starts, label: it.label, courts: courtOrder(it) }))),
        app: { users: cfg.users, purpose: cfg.purpose },
        idx: 0, cand: null, taken: [], results: [], stage: '',
      };
      saveRun();
    } finally {
      starting = false;
    }
    await resume();
  }

  // 화면이 꺼지지 않게 한다 (지원하지 않는 기기에서는 무시)
  let lock = null;
  async function keepAwake() {
    try {
      lock = await navigator.wakeLock.request('screen');
      return true;
    } catch {
      return false;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && run?.status === 'waiting') keepAwake();
  });

  const clock = (s) => {
    const p = (n) => String(n).padStart(2, '0');
    const h = Math.floor(s / 3600);
    return `${h >= 24 ? `${Math.floor(h / 24)}일 ` : ''}${h ? `${p(h % 24)}:` : ''}${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
  };

  async function waitStart() {
    const awake = await keepAwake();
    bar('로그인과 서버 시각 확인 중…');
    if (!(await isLoggedIn().catch(() => false))) return needLogin();
    const offset = run.openAt ? await serverOffset() : 0;
    const left = () => run.startAt - (Date.now() + offset);
    let alive = Date.now(); // 마지막으로 로그인을 확인한 때
    let lastCheck = left() < 60e3;
    let prevTick = Date.now();
    let checking = null;
    let lost = false;
    for (;;) {
      if (lost) return needLogin();
      const ms = left();
      if (ms <= 0) {
        if (ms < -2000 && Date.now() - prevTick > 2000) run.late = Math.round(-ms / 1000); // 화면이 꺼져 있었다는 뜻
        break;
      }
      prevTick = Date.now();
      if (!$('.big')) {
        bar(run.openAt ? `${openLabel(run.openAt)} 예약 오픈을 기다리는 중` : '시작을 기다리는 중', {
          sub: `${awake ? '화면을 켜 두고 이 화면을 그대로 두세요.' : '이 기기는 화면 꺼짐을 막지 못합니다. 화면을 가끔 눌러 주세요.'} 다른 앱으로 가면 멈춥니다.`,
        });
        $('.row').insertAdjacentHTML('beforebegin', '<div class="big"></div>');
      }
      $('.big').textContent = clock(Math.ceil(ms / 1000));
      // 2분마다, 그리고 1분 전에 한 번 더 로그인이 살아 있는지 본다 (화면을 한 번 불러와 로그인을 유지한다)
      const minuteLeft = !lastCheck && ms < 60e3;
      if (!checking && (minuteLeft || (ms > 60e3 && Date.now() - alive > 120e3))) {
        if (minuteLeft) lastCheck = true;
        alive = Date.now();
        saveRun();
        checking = fetch(timeUrl({ date: run.units[0].date, court: 1 }), { credentials: 'same-origin', cache: 'no-store' })
          .then(isLoggedIn)
          .then((ok) => (lost = !ok))
          .catch(() => {})
          .finally(() => (checking = null));
      }
      await sleep(Math.min(ms > 1500 ? 200 : 20, ms));
    }
    if (run.openAt) await waitOpened();
    run.status = 'running';
    saveRun();
    return nextCandidate();
  }

  /** 달력의 "예약불가"가 풀릴 때까지 확인한다. 1분이 지나면 조금 천천히 계속한다 */
  async function waitOpened() {
    bar('예약이 열렸는지 확인하는 중…');
    const t0 = Date.now();
    for (;;) {
      const st = await dayState(run.units[0].date).catch(() => '');
      if (st && st !== '예약불가') return;
      if (Date.now() - t0 > 60e3) bar('아직 예약이 열리지 않았습니다. 계속 확인하는 중…', { kind: 'warn' });
      await sleep(Date.now() - t0 > 60e3 ? 2000 : 700);
    }
  }

  function needLogin() {
    run.login = true; // 로그인하고 돌아오면 저절로 이어서 한다
    saveRun();
    bar('로그인이 필요합니다', {
      kind: 'warn',
      sub: '사이트에서 직접 로그인하세요. 로그인하면 이어서 진행합니다.',
      buttons: [['로그인 화면', () => (location.href = '/fmcs/18')], ['이어서 하기', resume, true]],
    });
  }

  /** 신청된 일정을 예약 목록에서 뺀다. 여러 면이면 신청된 만큼 면 수를 줄인다 */
  function removeBooked(u) {
    const i = cfg.list.findIndex((it) => it.date === u.date && it.starts.join() === u.starts.join());
    if (i < 0) return;
    if (cfg.list[i].count > 1) cfg.list[i].count--;
    else cfg.list.splice(i, 1);
    saveCfg();
  }

  function record(status, message) {
    const u = run.units[run.idx];
    if (status === 'ok' && isReal()) removeBooked(u);
    run.results.push({ date: u.date, label: u.label, court: run.cand?.court, status, message });
    run.idx++;
    run.cand = null;
    run.stage = '';
    saveRun();
  }
  const markTaken = (c) => run.taken.push(...c.nos.map((no) => keyOf(c.date, c.court, no)));

  /** 지금 일정에서 빈 코트를 찾아 그 코트의 시간 선택 화면으로 간다 */
  async function nextCandidate() {
    onAlert = null;
    if (run.idx >= run.units.length) return finish();
    const u = run.units[run.idx];
    bar(`${dateLabel(u.date)} ${u.label} 빈 코트 찾는 중…`);
    try {
      if (!(await isLoggedIn())) return needLogin();
      run.login = false;
      const [state, ...tables] = await Promise.all([dayState(u.date).catch(() => ''), ...u.courts.map((c) => timeTable(u.date, c).catch(() => null))]);
      // 시간표는 신청할 수 없는 날에도 빈자리로 나오므로 달력 상태를 함께 본다.
      // 오픈을 기다린 예약은 날짜마다 조금 늦게 열릴 수 있어 이것으로 건너뛰지 않는다
      if (!run.openAt && /예약불가|마감|휴관/.test(state)) {
        record('none', `지금은 신청할 수 없는 날짜 (${state})`);
        return nextCandidate();
      }
      if (tables.every((t) => !t)) throw new Error('응답 없음');
      let cand = null;
      u.courts.some((court, i) => {
        const t = tables[i];
        const s = t && u.starts.map((st) => t.find((x) => x.start === st));
        if (!s || s.some((x) => !x || !x.free || run.taken.includes(keyOf(u.date, court, x.no)))) return false;
        cand = { date: u.date, court, nos: s.map((x) => x.no) };
        return true;
      });
      if (!cand) {
        record('none', '빈 코트 없음');
        return nextCandidate();
      }
      run.cand = cand;
      run.stage = 'time';
      saveRun();
      const url = timeUrl(cand);
      if (location.pathname + location.search === url) refresh();
      else location.href = url;
    } catch (e) {
      bar('조회하지 못했습니다', { kind: 'warn', sub: e.message, buttons: [['다시 시도', nextCandidate, true]] });
    }
  }

  function skipCourt(reason) {
    toast(`${run.cand.court}번 코트: ${reason}`);
    markTaken(run.cand);
    run.cand = null;
    saveRun();
    return nextCandidate();
  }

  const box = (no) => document.querySelector(`input[name="time"][value^="${no};"]`);
  const checked = (c) => c.nos.every((no) => box(no)?.checked);

  /** 시간 체크. 사이트가 표를 한 번 더 그리는 경우가 있어 실제로 체크됐는지 확인하며 되풀이한다 */
  async function checkTimes(c) {
    let msg = '';
    onAlert = (m) => (msg = m);
    try {
      let steady = 0;
      for (let i = 0; i < 40; i++) {
        if (msg) return { error: msg };
        if (document.querySelector('.regist_list table tbody tr')) {
          if (checked(c)) {
            if (++steady >= 3) return {};
          } else {
            steady = 0;
            const els = c.nos.map(box);
            if (els.every(Boolean)) {
              if (els.some((el) => el.disabled)) return { taken: true };
              els.forEach((el) => !el.checked && el.click());
            } else if (i > 25) return { taken: true };
          }
        }
        await sleep(200);
      }
      return { error: '시간 체크박스를 선택하지 못했습니다' };
    } finally {
      onAlert = null;
    }
  }

  async function onTimePage() {
    const c = run.cand;
    const u = run.units[run.idx];
    bar(`${dateLabel(c.date)} ${u.label} ${c.court}번 코트 시간 체크 중…`);
    if (!(await isLoggedIn().catch(() => true))) return needLogin();
    const r = await checkTimes(c);
    if (r.taken) return skipCourt('이미 예약됨');
    if (r.error) {
      if (classify(r.error) === 'login') return needLogin();
      return trouble(r.error);
    }
    askCaptcha();
  }

  function trouble(message) {
    bar('확인이 필요합니다', {
      kind: 'warn',
      sub: message,
      buttons: [['다시 시도', () => refresh(), true], ['다음 코트', () => skipCourt('건너뜀')]],
    });
  }

  /**
   * 사이트는 캡차 상자(div.captcha) 전체에 [대관신청]과 같은 클릭 처리를 걸어 두었다.
   * 그래서 입력 칸이나 [새로고침]을 터치해도 신청으로 처리되어 알림이 뜨고 키보드가 닫힌다. 상자까지 클릭이 올라가지 않게 막는다.
   */
  function shieldCaptchaBox(input) {
    const area = input.closest('div.captcha');
    if (!area || area.dataset.ybShield) return;
    area.dataset.ybShield = '1';
    for (const child of area.children) child.addEventListener('click', (e) => e.stopPropagation());
    area.addEventListener('click', (e) => e.target === area && e.stopImmediatePropagation(), true);
  }

  function numericKeypad(input) {
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'off');
  }

  const BIG_BUTTON = 'display:block;box-sizing:border-box;width:100%;height:52px;line-height:52px;margin:10px 0;padding:0;font-size:17px;font-weight:600;border:0;border-radius:10px;background:#1f5fc4;color:#fff';

  /** 캡차 칸으로 옮겨 주고 사람이 입력하기를 기다린다 */
  function askCaptcha(note = '') {
    const c = run.cand;
    const input = document.getElementById('captcha');
    if (!input) return trouble('캡차 입력 칸을 찾지 못했습니다');
    bar(`${dateLabel(c.date)} ${c.court}번 코트 · 캡차 숫자를 입력하세요`, { kind: note ? 'warn' : '', sub: note || '시간은 체크했습니다. 입력 칸을 눌러 입력한 뒤 파란 [다음]을 누르세요.' });
    shieldCaptchaBox(input);
    numericKeypad(input);
    let btn = document.getElementById('yb-next');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'yb-next';
      btn.type = 'button';
      btn.textContent = '다음 (신청서로)';
      btn.style.cssText = BIG_BUTTON;
      // 사이트가 캡차 상자(div.captcha) 클릭에도 신청 처리를 걸어 둘 수 있어 상자 밖에 둔다
      (input.closest('div.captcha') || input).insertAdjacentElement('afterend', btn);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        submitTime();
      });
    }
    input.scrollIntoView({ block: 'center' });
    // 터치 기기는 사람이 칸을 눌러야 키보드가 나오므로 미리 포커스를 주지 않는다
    if (!navigator.maxTouchPoints) input.focus({ preventScroll: true });
  }

  let sending = false;
  async function submitTime() {
    const input = document.getElementById('captcha');
    if (sending || !input) return;
    if (!input.value.trim()) return toast('캡차 숫자를 입력하세요.');
    sending = true;
    input.blur();
    let msg = '';
    try {
      if (!checked(run.cand)) {
        const r = await checkTimes(run.cand);
        if (r.taken) return void skipCourt('이미 예약됨');
        if (r.error) return void trouble(r.error);
      }
      bar('신청서 화면으로 가는 중…');
      onAlert = (m) => (msg = m);
      const btn = document.querySelector('button.action_application');
      if (!btn) return void trouble('[대관신청] 버튼을 찾지 못했습니다');
      // 사이트는 버튼과 바깥 캡차 상자에 같은 처리를 걸어 두어 한 번 누르면 두 번 실행된다. 한 번만 실행되게 한다
      btn.addEventListener('click', (e) => e.stopPropagation(), { once: true });
      btn.click();
      for (let i = 0; i < 150 && !msg; i++) await sleep(100); // 넘어가면 이 화면의 코드는 여기서 끝난다
    } finally {
      onAlert = null;
      sending = false;
    }
    if (!msg) return trouble('신청서 화면으로 넘어가지 않았습니다');
    const kind = classify(msg);
    if (kind === 'captcha') return retryCaptcha();
    if (kind === 'login') return needLogin();
    if (kind === 'limit') {
      record('limit', msg);
      return nextCandidate();
    }
    if (kind === 'rejected') return skipCourt(msg);
    return trouble(msg);
  }

  function retryCaptcha() {
    document.querySelector('button.process_captcha_reload')?.click();
    document.getElementById('captcha').value = '';
    askCaptcha('캡차가 맞지 않습니다. 새 그림의 숫자를 입력하세요.');
  }

  // 캡차 칸의 Enter와 사이트의 [확인]·[대관신청] 버튼도 [다음]과 같게 처리한다
  const atCaptcha = () => run?.status === 'running' && !isWritePage() && !!document.getElementById('yb-next');
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'captcha' && atCaptcha()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      submitTime();
    }
  }, true);
  window.addEventListener('click', (e) => {
    // isTrusted: submitTime이 스스로 누르는 [대관신청]은 그대로 통과시킨다
    if (e.isTrusted && atCaptcha() && e.target.closest?.('button.process_captcha_check, button.action_application')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      submitTime();
    }
  }, true);

  // ── ③ 신청서 ──
  function setValue(el, v) {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const formVal = (n) => document.querySelector(`#writeForm [name="${n}"]`)?.value || '';
  /** 신청서의 날짜·코트·시간이 지금 하려는 것과 같은지 */
  function formMatches(c) {
    const nos = formVal('time_datas').split('|').map((x) => x.split(';')[0]).filter(Boolean);
    return compact(formVal('start_date')) === compact(c.date) && formVal('place_code') === placeOf(c.court) && nos.length === c.nos.length && c.nos.every((n) => nos.includes(n));
  }

  /** 신청서를 채운다. 문제가 있으면 그 내용을 돌려준다 */
  function fillForm() {
    const f = document.getElementById('writeForm');
    const name = f.querySelector('#mem_nm')?.value;
    if (!name || !f.querySelector('#mobile_tel')?.value) return '신청자 이름이나 휴대전화가 비어 있습니다. 사이트 회원정보를 확인하세요';
    setValue(f.querySelector('#team_nm'), name);
    const personal = f.querySelector('#team_yn2');
    if (personal && !personal.checked) personal.click();
    setValue(f.querySelector('#users'), String(run.app.users));
    setValue(f.querySelector('#purpose'), run.app.purpose);
    const agree = ['agree_use', 'agree_private'].map((n) => f.querySelector(`input[name="${n}"]`));
    agree.forEach((cb) => cb && !cb.checked && cb.click());
    const filled = f.querySelector('#users').value === String(run.app.users) && f.querySelector('#purpose').value === run.app.purpose && agree.every((cb) => cb?.checked);
    return filled ? '' : '신청서 일부가 채워지지 않았습니다';
  }

  async function onForm(note = '') {
    const c = run.cand;
    if (!isReal()) sessionStorage.setItem('ybm_form', location.href);
    if (!formMatches(c)) return trouble('신청서의 날짜·코트·시간이 목록과 다릅니다');
    const problem = fillForm();
    if (problem) return trouble(problem);
    if (run.stage !== 'form') {
      if (!isReal()) markTaken(c); // 같은 시간에 여러 면을 시험할 때 다른 코트로 가도록
      run.stage = 'form';
      saveRun();
    }
    if (isReal()) askSubmit(note);
    else formDone();
  }

  /** 실제 예약: 두 번째 캡차를 넣고 [예약 신청]을 누르기를 기다린다 */
  function askSubmit(note = '') {
    const c = run.cand;
    if (!showFormCaptcha()) return trouble('두 번째 캡차 칸을 찾지 못했습니다');
    bar(`${dateLabel(c.date)} ${c.court}번 코트 · 두 번째 캡차를 입력하세요`, { kind: note ? 'warn' : '', sub: note || '신청서는 채웠습니다. 숫자를 넣고 파란 [예약 신청]을 누르면 실제로 신청됩니다.' });
    if (document.getElementById('yb-submit')) return;
    const input = document.querySelector('#writeForm input[name="captcha"]');
    const btn = document.createElement('button');
    btn.id = 'yb-submit';
    btn.type = 'button';
    btn.textContent = '예약 신청 (제출)';
    btn.style.cssText = BIG_BUTTON;
    (input.closest('div.captcha') || input).insertAdjacentElement('afterend', btn);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      submitForm();
    });
  }

  let visit = 0; // 뒤로 가기로 되살아난 화면에서 예전 대기를 끝내기 위한 번호
  async function submitForm() {
    const input = document.querySelector('#writeForm input[name="captcha"]');
    if (sending || !input) return;
    if (!input.value.trim()) return toast('캡차 숫자를 입력하세요.');
    if (!formMatches(run.cand)) return trouble('신청서의 날짜·코트·시간이 목록과 다릅니다');
    const btn = document.querySelector('#writeForm button[type="submit"]');
    if (!btn) return trouble('[시설예약신청] 버튼을 찾지 못했습니다');
    sending = true;
    const me = visit;
    let msg = '';
    input.blur();
    bar('예약 신청 중… 화면을 닫지 마세요');
    run.stage = 'submitted'; // 누르기 전에 적어 둔다. 이 뒤로는 결과를 확인하기 전에 다시 제출하지 않는다
    saveRun();
    onAlert = (m) => (msg ||= m);
    btn.click();
    for (let i = 0; i < 600 && !msg && me === visit; i++) await sleep(100); // 넘어가면 이 화면의 코드는 여기서 끝난다
    if (me !== visit) return;
    onAlert = null;
    sending = false;
    const kind = msg && classify(msg);
    if (kind === 'captcha' || kind === 'check') {
      // 사이트가 보내기 전에 화면에서 막은 경우
      run.stage = 'form';
      saveRun();
      return kind === 'captcha' ? againForm(msg) : askSubmit(msg);
    }
    return checkSubmitted(msg, !msg);
  }

  function againForm(note) {
    document.querySelector('button.process_captcha_reload')?.click();
    const input = document.querySelector('#writeForm input[name="captcha"]');
    if (input) input.value = '';
    return onForm(note);
  }

  /** 제출한 뒤의 결과 확인. 예약 목록에서 확인되지 않으면 절대 스스로 다시 제출하지 않는다 */
  async function checkSubmitted(msg = '', noReply = false) {
    const c = run.cand;
    const u = run.units[run.idx];
    const q = new URLSearchParams(location.search);
    const rentNo = q.get('action') === 'reg_read' ? q.get('rent_no') : '';
    const succeed = (no, how) => {
      markTaken(c);
      record('ok', `신청 완료 · 접수번호 ${no}${how}`);
      return nextCandidate();
    };
    if (rentNo) return succeed(rentNo, '');
    bar('신청됐는지 예약 목록에서 확인하는 중…');
    let known = false;
    for (let i = 0; i < 3; i++) {
      try {
        const v = (await myRents()).find((x) => sameRent(x, c, u.starts[0]));
        if (v) return succeed(v.rent_no, ' (예약 목록에서 확인)');
        known = true;
      } catch {
        known = false;
      }
      await sleep(1000);
    }
    const again = ['다시 확인', () => checkSubmitted(msg, noReply), true];
    if (!known) {
      return bar('신청됐는지 확인하지 못했습니다', { kind: 'warn', sub: `${msg ? `${msg} / ` : ''}다시 신청하지 말고 [다시 확인]을 누르세요.`, buttons: [again] });
    }
    if (msg && classify(msg) === 'limit') {
      record('limit', msg);
      return nextCandidate();
    }
    if (msg && classify(msg) === 'rejected') {
      run.stage = '';
      return skipCourt(msg);
    }
    if (noReply) {
      // 서버가 아직 처리 중일 수 있으므로 다시 제출하게 하지 않는다
      return bar('사이트 응답이 없습니다', { kind: 'warn', sub: '아직 처리 중일 수 있습니다. 다시 신청하지 말고 잠시 뒤 [다시 확인]을 누르세요.', buttons: [again] });
    }
    if (isWritePage() && document.getElementById('writeForm')) {
      run.stage = 'form';
      saveRun();
      return againForm('신청되지 않았습니다. 새 그림의 숫자를 넣고 다시 [예약 신청]을 누르세요.');
    }
    bar('예약 목록에 없습니다. 신청되지 않은 것으로 보입니다', {
      kind: 'warn',
      sub: `${dateLabel(c.date)} ${c.court}번 코트`,
      buttons: [again, ['빈 코트부터 다시', () => { run.cand = null; run.stage = ''; saveRun(); nextCandidate(); }]],
    });
  }

  /** 신청서의 두 번째 캡차 칸으로 화면을 옮긴다. 그림이 늦게 떠서 위치가 밀리면 한 번 더 맞춘다 */
  function showFormCaptcha() {
    const input = document.querySelector('#writeForm input[name="captcha"]');
    if (!input) return false;
    numericKeypad(input);
    const go = () => document.activeElement !== input && input.scrollIntoView({ block: 'center' });
    requestAnimationFrame(go);
    if (document.readyState !== 'complete') window.addEventListener('load', () => setTimeout(go, 100), { once: true });
    return true;
  }

  function formDone() {
    const last = run.idx + 1 >= run.units.length;
    const found = showFormCaptcha();
    bar(`${dateLabel(run.cand.date)} ${run.cand.court}번 코트 신청서 입력 완료`, {
      kind: 'ok',
      sub: found ? '두 번째 캡차 칸입니다. 숫자를 넣어 보고, 위로 올려 신청 내용도 확인하세요. 시험이라 제출은 막혀 있습니다.' : '시험이라 여기서 멈춥니다. 신청 내용을 확인해 보세요.',
      buttons: [[last ? '결과 보기' : '다음 일정', () => { record('ok', '신청서 입력까지 성공'); nextCandidate(); }, true]],
    });
  }

  // ── ④ 결과 ──
  function finish() {
    run.status = 'done';
    saveRun();
    lock?.release?.().catch(() => {});
    const ok = run.results.filter((r) => r.status === 'ok').length;
    ui.innerHTML = `<div class="panel"><h2>${run.stopped ? '중지했습니다' : isReal() ? '예약이 끝났습니다' : '시험이 끝났습니다'}</h2>
      <div>${isReal() ? '신청 완료' : '신청서까지 성공'} ${ok} / ${run.units.length}</div>
      ${run.late ? `<div class="err">시작 시각보다 ${run.late}초 늦게 시작했습니다. 기다리는 동안 화면이 꺼졌을 수 있습니다.</div>` : ''}
      ${run.results.map((r) => `<div class="li"><b>${r.status === 'ok' ? '○' : r.status === 'unknown' ? '?' : '✕'}</b><span>${dateLabel(r.date)} ${esc(r.label)}${r.court ? ` · ${r.court}번 코트` : ''}<br><span class="mut">${esc(r.message)}</span></span></div>`).join('')}
      <div class="mut" style="margin-top:10px">${isReal() ? (ok ? '관리자가 승인한 뒤 <b>48시간 안에 입금</b>해야 합니다. 쓰지 않을 예약은 사이트에서 직접 취소하세요.' : '신청된 예약이 없습니다.') : '시험이라 실제 예약은 생기지 않았습니다.'}</div>
      <div class="row"><button id="back" class="pri" style="flex:1">설정 화면으로</button></div></div>`;
    $('#back').onclick = () => {
      run = null;
      saveRun();
      location.href = HOME;
    };
  }

  /** 지금 열린 화면과 진행 상태를 보고 이어서 한다 */
  async function resume() {
    if (!run) return location.pathname.startsWith('/fmcs/3') && !isWritePage() ? open() : fab();
    if (run.status === 'done') return finish();
    if (run.status === 'waiting') return waitStart();
    if (run.stage === 'submitted') return checkSubmitted();
    const q = new URLSearchParams(location.search);
    const c = run.cand;
    if (!c) return nextCandidate();
    if (isWritePage() && document.getElementById('writeForm')) return onForm();
    if (q.get('base_date') === compact(c.date) && q.get('place') === placeOf(c.court) && !q.get('action')) return onTimePage();
    if (!(await isLoggedIn().catch(() => true))) return needLogin();
    if (run.login) {
      run.login = false;
      return nextCandidate();
    }
    bar('예약 진행이 멈춰 있습니다', { kind: 'warn', sub: '다른 화면으로 이동했습니다.', buttons: [['이어서 하기', nextCandidate, true]] });
  }

  // 뒤로 가기로 예전 화면이 되살아나면 진행 상태를 다시 읽는다.
  // 신청서는 새로고침하면 첫 번째 캡차부터 다시 해야 할 수 있어 화면을 그대로 두고 이어서 한다.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    if (!isWritePage()) return refresh();
    visit++;
    sending = false;
    onAlert = null;
    run = load(sessionStorage, 'ybm_run', null);
    resume();
  });
  resume();
})();
