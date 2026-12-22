// ==UserScript==
// @name         양벌 테니스 예약 도우미 (시험판)
// @namespace    https://github.com/dnrep00/yangbeol-reservation
// @version      0.1.2
// @description  예약 사이트에서 시간 체크와 신청서 입력을 도와줍니다. 시험판은 제출하지 않습니다.
// @match        https://gjcenter.gjcs.or.kr/*
// @run-at       document-end
// @grant        none
// @updateURL    https://raw.githubusercontent.com/dnrep00/yangbeol-reservation/main/mobile/yangbeol-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/dnrep00/yangbeol-reservation/main/mobile/yangbeol-helper.user.js
// @noframes
// ==/UserScript==

// - 캡차는 사람이 직접 입력한다. 자동으로 풀지 않는다.
// - 아이디/비밀번호를 읽거나 저장하지 않는다. 로그인은 사람이 사이트에서 직접 한다.
// - 저장하는 것은 예약 희망 목록과 인원·목적뿐이고, 이 브라우저 안에만 남는다.
// - 시험판: 도우미가 연 신청서의 제출을 막는다.
(function () {
  'use strict';
  if (window.top !== window.self || window.__ybHelper) return;
  window.__ybHelper = true;

  const VERSION = '0.1.2';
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
  const cfg = Object.assign({ list: [], courts: [], fallback: true, users: 4, purpose: '테니스 운동' }, load(localStorage, 'ybm_cfg', {}));
  const saveCfg = () => localStorage.setItem('ybm_cfg', JSON.stringify(cfg));
  let run = load(sessionStorage, 'ybm_run', null); // 화면이 바뀌어도 이어서 하기 위한 진행 상태
  if (run && Date.now() - run.savedAt > RUN_MAX_AGE) run = null;
  const saveRun = () => {
    if (run) sessionStorage.setItem('ybm_run', JSON.stringify({ ...run, savedAt: Date.now() }));
    else sessionStorage.removeItem('ybm_run');
  };

  // ── 유틸 ──
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  const dateLabel = (d) => `${+d.slice(5, 7)}/${+d.slice(8)} (${DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]})`;
  const compact = (d) => d.replaceAll('-', '');
  const placeOf = (court) => String(24 + court);
  const keyOf = (date, court, no) => `${date}|${court}|${no}`;
  const shortName = (n) => String(n).replace('(주말)', '');
  const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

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
    if (/초과|한도|횟수|제한|이미.*신청/.test(m)) return 'limit';
    return 'rejected';
  }

  // ── 시험판 안전장치: 도우미가 연 신청서는 제출하지 못하게 막는다 ──
  const isWritePage = () => new URLSearchParams(location.search).get('action') === 'write';
  const isGuarded = () => isWritePage() && (!!run || sessionStorage.getItem('ybm_form') === location.href);
  const blockSubmit = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    toast('시험판이라 제출을 막았습니다.');
  };
  window.addEventListener('submit', (e) => isGuarded() && e.target.id === 'writeForm' && blockSubmit(e), true);
  window.addEventListener('click', (e) => {
    if (isGuarded() && e.target.closest?.('#writeForm button[type="submit"], #writeForm input[type="submit"], #writeForm input[type="image"]')) blockSubmit(e);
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
    ui.innerHTML = `<div class="bar ${kind}"><div><b>${n}</b> ${esc(text)} <span class="tag">시험판</span></div>${sub ? `<div class="mut">${esc(sub)}</div>` : ''}<div class="row">${buttons
      .map((b, i) => `<button data-i="${i}" class="${b[2] ? 'pri' : ''}">${esc(b[0])}</button>`)
      .join('')}<span class="sp"></span><button data-stop>중지</button></div></div>`;
    ui.querySelectorAll('[data-i]').forEach((el) => (el.onclick = () => buttons[+el.dataset.i][1]()));
    $('[data-stop]').onclick = stop;
  }
  function stop() {
    if (!run) return;
    run.status = 'done';
    run.stopped = true;
    saveRun();
    onAlert = null;
    location.reload(); // 돌고 있던 대기·확인을 모두 끝낸다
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
    $('.fab').onclick = setup;
  }

  function setup() {
    const scroll = $('.panel')?.scrollTop || 0;
    ui.innerHTML = `<div class="panel">
      <div class="row" style="margin:0"><h2>예약 도우미</h2><span class="tag">시험판 ${VERSION} · 제출 안 함</span><span class="sp"></span><button class="x" id="close" aria-label="닫기">✕</button></div>
      <h3>날짜와 시간</h3>
      <div class="row"><input type="date" id="date" min="${todayKst()}" value="${draft.date}" aria-label="이용 날짜"><span class="mut">같은 시간</span><input type="number" id="count" min="1" max="12" value="${draft.count}" aria-label="코트 면 수"><span class="mut">면</span></div>
      <div class="row">${draft.slots ? draft.slots.map((s) => `<button data-slot="${s.start}" class="${draft.picked.includes(s.start) ? 'on' : ''}">${esc(shortName(s.name))} ${s.start.slice(0, 2)}–${s.end.slice(0, 2)}</button>`).join('') : '<span class="mut">이미 열린 달의 날짜를 고르면 시간이 나옵니다.</span>'}</div>
      ${draft.msg ? `<div class="err">${esc(draft.msg)}</div>` : ''}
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
          (it, i) => `<div class="li"><b>${i + 1}</b><span style="flex:1">${dateLabel(it.date)} ${esc(it.label)}${it.count > 1 ? ` × ${it.count}면` : ''}<br><span class="mut">코트: ${it.courts?.length ? `이 날짜만 ${courtText(it.courts, it.fallback)}` : '기본 순서'}</span></span>
          <button class="x" data-up="${i}" aria-label="위로" ${i ? '' : 'disabled'}>↑</button><button class="x" data-edit="${i}">코트</button><button class="x" data-del="${i}" aria-label="삭제">✕</button></div>
          ${draft.editing === i ? `${courtButtons(it.courts || [], 'data-rc')}<label class="row"><input type="checkbox" id="rfb" style="min-height:0;width:20px;height:20px" ${it.fallback ? 'checked' : ''}> 다 차면 나머지 코트도 시도</label>` : ''}`,
        )
        .join('') || '<div class="mut">아직 없습니다.</div>'}
      <div class="row" style="margin-top:14px"><button id="wait">1분 대기 시험</button><button id="go" class="pri" style="flex:1">지금 시험 시작</button></div>
      <div class="mut" style="margin-top:6px">신청서 입력까지만 하고 제출하지 않습니다. 예약은 생기지 않습니다.</div>
    </div>`;
    $('.panel').scrollTop = scroll;
    const on = (sel, ev, fn) => ui.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, () => fn(el)));
    const upd = () => { saveCfg(); setup(); };
    on('#close', 'click', fab);
    on('#date', 'change', (el) => pickDate(el.value));
    on('#count', 'change', (el) => (draft.count = Math.min(12, Math.max(1, Math.round(+el.value) || 1))));
    on('[data-slot]', 'click', (el) => { draft.picked = toggle(draft.picked, el.dataset.slot); draft.msg = ''; setup(); });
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
    on('#go', 'click', () => start(0));
    on('#wait', 'click', () => start(60e3));
  }

  async function pickDate(date) {
    Object.assign(draft, { date, slots: null, picked: [], msg: '' });
    if (!date) return setup();
    try {
      const [state, slots] = await Promise.all([dayState(date), timeTable(date, 1)]);
      if (draft.date !== date) return;
      if (date < todayKst()) draft.msg = '지난 날짜입니다.';
      else if (state === '휴관일') draft.msg = '휴관일입니다.';
      else if (state === '예약불가') draft.msg = '아직 예약이 열리지 않은 날짜라 시험할 수 없습니다.';
      else if (!slots.length) draft.msg = '이날은 회차 정보가 없습니다.';
      else draft.slots = slots;
    } catch (e) {
      draft.msg = `시간을 불러오지 못했습니다 (${e.message})`;
    }
    setup();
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
  async function start(delay) {
    const list = cfg.list.filter((it) => it.date >= todayKst());
    if (!list.length) {
      draft.msg = '예약 목록에 날짜를 먼저 추가하세요.';
      $('.panel').scrollTop = 0;
      return setup();
    }
    run = {
      status: delay ? 'waiting' : 'running',
      startAt: Date.now() + delay,
      units: list.flatMap((it) => Array.from({ length: it.count || 1 }, () => ({ date: it.date, starts: it.starts, label: it.label, courts: courtOrder(it) }))),
      app: { users: cfg.users, purpose: cfg.purpose },
      idx: 0, cand: null, taken: [], results: [], stage: '',
    };
    saveRun();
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

  async function waitStart() {
    const awake = await keepAwake();
    if (!(await isLoggedIn().catch(() => false))) return needLogin();
    for (;;) {
      const left = run.startAt - Date.now();
      if (left <= 0) {
        if (left < -2000) run.late = Math.round(-left / 1000); // 화면이 꺼져 있었다는 뜻
        break;
      }
      const s = Math.ceil(left / 1000);
      if (!$('.big')) {
        bar('시작을 기다리는 중', { sub: awake ? '화면을 켜 둔 채로 기다리세요.' : '이 기기는 화면 꺼짐을 막지 못합니다. 화면을 가끔 눌러 주세요.' });
        $('.row').insertAdjacentHTML('beforebegin', '<div class="big"></div>');
      }
      $('.big').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      await sleep(Math.min(200, left));
    }
    run.status = 'running';
    saveRun();
    return nextCandidate();
  }

  function needLogin() {
    bar('로그인이 필요합니다', {
      kind: 'warn',
      sub: '사이트에서 직접 로그인한 뒤 [이어서 하기]를 누르세요.',
      buttons: [['로그인 화면', () => (location.href = '/fmcs/18')], ['이어서 하기', resume, true]],
    });
  }

  function record(status, message) {
    const u = run.units[run.idx];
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
      const tables = await Promise.all(u.courts.map((c) => timeTable(u.date, c).catch(() => null)));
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
      if (location.pathname + location.search === url) location.reload();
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
      buttons: [['다시 시도', () => location.reload(), true], ['다음 코트', () => skipCourt('건너뜀')]],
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
      btn.style.cssText = 'display:block;box-sizing:border-box;width:100%;height:52px;line-height:52px;margin:10px 0;padding:0;font-size:17px;font-weight:600;border:0;border-radius:10px;background:#1f5fc4;color:#fff';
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

  async function onForm() {
    const f = document.getElementById('writeForm');
    sessionStorage.setItem('ybm_form', location.href);
    if (run.stage === 'form') return formDone(); // 새로고침한 경우
    const c = run.cand;
    const val = (n) => f.querySelector(`[name="${n}"]`)?.value || '';
    const nos = val('time_datas').split('|').map((s) => s.split(';')[0]).filter(Boolean);
    const same = compact(val('start_date')) === compact(c.date) && val('place_code') === placeOf(c.court) && nos.length === c.nos.length && c.nos.every((n) => nos.includes(n));
    if (!same) return trouble('신청서의 날짜·코트·시간이 목록과 다릅니다');

    const name = f.querySelector('#mem_nm')?.value;
    if (!name || !f.querySelector('#mobile_tel')?.value) return trouble('신청자 이름이나 휴대전화가 비어 있습니다. 사이트 회원정보를 확인하세요');
    setValue(f.querySelector('#team_nm'), name);
    const personal = f.querySelector('#team_yn2');
    if (personal && !personal.checked) personal.click();
    setValue(f.querySelector('#users'), String(run.app.users));
    setValue(f.querySelector('#purpose'), run.app.purpose);
    for (const n of ['agree_use', 'agree_private']) {
      const cb = f.querySelector(`input[name="${n}"]`);
      if (cb && !cb.checked) cb.click();
    }
    const filled = f.querySelector('#users').value === String(run.app.users) && f.querySelector('#purpose').value === run.app.purpose && ['agree_use', 'agree_private'].every((n) => f.querySelector(`input[name="${n}"]`)?.checked);
    if (!filled) return trouble('신청서 일부가 채워지지 않았습니다');
    markTaken(c); // 같은 시간에 여러 면을 시험할 때 다른 코트로 가도록
    run.stage = 'form';
    saveRun();
    formDone();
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
      sub: found ? '두 번째 캡차 칸입니다. 숫자를 넣어 보고, 위로 올려 신청 내용도 확인하세요. 시험판이라 제출은 막혀 있습니다.' : '시험판이라 여기서 멈춥니다. 신청 내용을 확인해 보세요.',
      buttons: [[last ? '결과 보기' : '다음 일정', () => { record('ok', '신청서 입력까지 성공'); nextCandidate(); }, true]],
    });
  }

  // ── ④ 결과 ──
  function finish() {
    run.status = 'done';
    saveRun();
    lock?.release?.().catch(() => {});
    const ok = run.results.filter((r) => r.status === 'ok').length;
    ui.innerHTML = `<div class="panel"><h2>${run.stopped ? '중지했습니다' : '시험이 끝났습니다'}</h2>
      <div>신청서까지 성공 ${ok} / ${run.units.length}</div>
      ${run.late ? `<div class="err">시작 시각보다 ${run.late}초 늦게 시작했습니다. 기다리는 동안 화면이 꺼졌을 수 있습니다.</div>` : ''}
      ${run.results.map((r) => `<div class="li"><b>${r.status === 'ok' ? '○' : '✕'}</b><span>${dateLabel(r.date)} ${esc(r.label)}${r.court ? ` · ${r.court}번 코트` : ''}<br><span class="mut">${esc(r.message)}</span></span></div>`).join('')}
      <div class="mut" style="margin-top:10px">시험판이라 실제 예약은 생기지 않았습니다.</div>
      <div class="row"><button id="back" class="pri" style="flex:1">설정 화면으로</button></div></div>`;
    $('#back').onclick = () => {
      run = null;
      saveRun();
      location.href = HOME;
    };
  }

  /** 지금 열린 화면과 진행 상태를 보고 이어서 한다 */
  async function resume() {
    if (!run) return location.pathname.startsWith('/fmcs/3') && !isWritePage() ? setup() : fab();
    if (run.status === 'done') return finish();
    if (run.status === 'waiting') return waitStart();
    const q = new URLSearchParams(location.search);
    const c = run.cand;
    if (!c) return nextCandidate();
    if (isWritePage() && document.getElementById('writeForm')) return onForm();
    if (q.get('base_date') === compact(c.date) && q.get('place') === placeOf(c.court) && !q.get('action')) return onTimePage();
    if (!(await isLoggedIn().catch(() => true))) return needLogin();
    bar('예약 진행이 멈춰 있습니다', { kind: 'warn', sub: '다른 화면으로 이동했습니다.', buttons: [['이어서 하기', nextCandidate, true]] });
  }

  // 뒤로 가기로 예전 화면이 되살아나면 상태가 어긋나므로 새로 읽는다
  window.addEventListener('pageshow', (e) => e.persisted && location.reload());
  resume();
})();
