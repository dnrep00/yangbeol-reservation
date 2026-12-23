// 양벌 테니스 예약 대시보드 (빌드 없는 순수 JS)
'use strict';

const TOKEN = new URLSearchParams(location.search).get('t') || '';
const COURTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const STEPS = ['check', 'captcha1', 'form', 'captcha2'];
const STEP_LABEL = { search: '빈 코트 찾는 중', check: '시간 체크', captcha1: '캡차①', form: '신청서 입력', captcha2: '캡차②' };
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

// ── 상태 ──
const S = {
  cfg: null, // { requests, defaultCourts:{order,fallback}, application, hasAccount }
  saved: '', // 저장된 내용 (변경 감지용)
  win: null, // { today, nextOpenAt, targetMonth, openMonth, offset }
  eng: null, // 서버 엔진 상태
  logs: [],
  viewMonth: null,
  months: {}, // ym → { date: state }
  slots: {}, // date → [{name,start,end,amount}]
  selected: new Set(),
  chosen: new Set(), // 고른 시작 시각
  addCount: 1,
  editing: new Set(), // 코트 변경 펼친 줄 (row._id)
  msg: null, // { text, kind }
  doneDismissed: false,
  lastCaptchaAt: 0,
  busy: false,
};
let rowSeq = 1;

// ── 유틸 ──
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const p2 = (n) => String(n).padStart(2, '0');

function kst(ms) {
  const d = new Date(ms + 9 * 3600e3);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds(), dow: d.getUTCDay() };
}
const serverNow = () => Date.now() + (S.eng?.offset ?? S.win?.offset ?? 0);
const fmtClock = (ms) => { const k = kst(ms); return `${p2(k.hh)}:${p2(k.mm)}:${p2(k.ss)}`; };
const fmtMD = (ms) => { const k = kst(ms); return `${k.m}/${k.d} (${DOW[k.dow]}) ${p2(k.hh)}:${p2(k.mm)}`; };
function dowOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
const dateLabel = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))} (${DOW[dowOf(date)]})`;
function addMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + m - 1 + n;
  return `${Math.floor(t / 12)}-${p2((t % 12) + 1)}`;
}
function remainText(ms) {
  if (ms <= 0) return '0초';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}일 ${p2(h)}:${p2(m)}:${p2(sec)}`;
  return `${p2(h)}:${p2(m)}:${p2(sec)}`;
}
const startsOf = (r) => (Array.isArray(r.start) ? r.start : [r.start]).filter(Boolean);

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-yb-token': TOKEN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `오류 ${res.status}`);
  return j;
}

function setMsg(text, kind = 'err') {
  S.msg = text ? { text, kind } : null;
  const el = $('#msg');
  if (el) {
    el.className = `msg ${kind}`;
    el.textContent = text || '';
  }
}

// ── 사이트 정보 ──
async function loadMonth(ym) {
  if (S.months[ym]) return S.months[ym];
  const rows = await api(`/api/month?ym=${ym}`);
  S.months[ym] = Object.fromEntries(rows.map((r) => [r.date, r.state]));
  return S.months[ym];
}
const slotPromises = {};
function loadSlots(date) {
  if (S.slots[date]) return Promise.resolve(S.slots[date]);
  if (!slotPromises[date]) {
    slotPromises[date] = api(`/api/slots?date=${date}`)
      .then((rows) => (S.slots[date] = rows))
      .catch((e) => {
        delete slotPromises[date];
        throw e;
      });
  }
  return slotPromises[date];
}
function slotLabel(date, starts) {
  const table = S.slots[date];
  if (!table) return starts.join('+');
  const parts = starts.map((st) => {
    const s = table.find((x) => x.start === st);
    return s ? `${s.name.replace('(주말)', '')} ${s.start.slice(0, 2)}–${s.end.slice(0, 2)}` : st;
  });
  return parts.join(' + ');
}
function amountOf(r) {
  const table = S.slots[r.date];
  if (!table) return 0;
  return startsOf(r).reduce((s, st) => s + (table.find((x) => x.start === st)?.amount || 0), 0) * (r.count || 1);
}

// ── 날짜 규칙 ──
function monthKind(ym) {
  if (!S.win) return 'unknown';
  if (ym > S.win.targetMonth) return 'future';
  if (ym === S.win.targetMonth) return 'target';
  return 'open';
}
const isClosed = (date) => date >= S.win.today && monthKind(date.slice(0, 7)) === 'open' && /예약불가|마감|휴관/.test(S.months[date.slice(0, 7)]?.[date] || '');
/** 목록에 있는 날짜의 달력 상태를 불러온다. fresh면 이미 불러온 달도 다시 조회 */
async function loadListMonths(fresh = false) {
  const yms = [...new Set(S.cfg.requests.map((r) => r.date).filter((d) => d >= S.win.today).map((d) => d.slice(0, 7)))].filter((ym) => monthKind(ym) === 'open');
  if (fresh) yms.forEach((ym) => delete S.months[ym]);
  await Promise.all(yms.map((ym) => loadMonth(ym).catch(() => null)));
}
function rowWarning(r) {
  if (!S.win) return '';
  if (r.date < S.win.today) return '지난 날짜입니다. 실행할 때 빠집니다.';
  const k = monthKind(r.date.slice(0, 7));
  if (isClosed(r.date)) return '지금은 사이트가 신청을 받지 않는 날짜입니다. [지금 예약 시작]에서도 빠집니다.';
  if (k === 'open') return '이미 열린 달이라 자동 대기에서는 빠지고, [지금 예약 시작]으로만 시도됩니다.';
  if (k === 'future') return '아직 열리지 않는 달입니다. 다음 오픈 뒤에 다시 시도하세요.';
  return '';
}

// ── 설정 변경 ──
const snapshotCfg = () => JSON.stringify({ r: S.cfg.requests.map(cleanRow), d: S.cfg.defaultCourts, a: S.cfg.application });
const isDirty = () => S.cfg && snapshotCfg() !== S.saved;
function cleanRow(r) {
  const out = { date: r.date, start: startsOf(r), count: r.count || 1 };
  if (Array.isArray(r.courts) && r.courts.length) {
    out.courts = r.courts;
    out.courtsFallback = !!r.courtsFallback;
  } else out.courts = 'any';
  return out;
}
function adoptConfig(cfg) {
  cfg.requests = cfg.requests.map((r) => ({ ...r, start: startsOf(r), _id: rowSeq++ }));
  S.cfg = cfg;
  S.saved = snapshotCfg();
  S.editing.clear();
}
async function save(quiet = false) {
  const body = { requests: S.cfg.requests.map(cleanRow), defaultCourts: S.cfg.defaultCourts, application: S.cfg.application };
  const cfg = await api('/api/config', body);
  adoptConfig(cfg);
  if (!quiet) setMsg('저장했습니다.', 'ok');
  render();
}

function defaultOrderText(dc) {
  if (!dc.order.length) return '아무 코트 (1번부터 12번 순서로)';
  const rest = COURTS.filter((c) => !dc.order.includes(c));
  let t = dc.order.join(' → ');
  if (dc.fallback && rest.length) t += ` → 나머지 ${rest.join(', ')}`;
  else if (!dc.fallback) t += ' (이 코트들이 다 차면 그 날짜는 포기)';
  return t;
}
function rowCourtsText(r) {
  if (!Array.isArray(r.courts) || !r.courts.length) return '코트: 기본 순서';
  return `코트: 이 날짜만 ${r.courts.join(' → ')}${r.courtsFallback ? ' → 나머지' : ''}`;
}
function courtGrid(order, small, attr) {
  return `<div class="courts${small ? ' small' : ''}">${COURTS.map((c) => {
    const k = order.indexOf(c);
    return `<button class="court${k >= 0 ? ' on' : ''}" ${attr}="${c}" aria-label="${c}번 코트${k >= 0 ? `, ${k + 1}순위` : ''}">${c}${k >= 0 ? `<b>${k + 1}</b>` : ''}</button>`;
  }).join('')}</div>`;
}

// ── 화면 결정 ──
function currentView() {
  const st = S.eng?.status;
  if (st === 'waiting' || st === 'running' || S.eng?.running) return 'run';
  if ((st === 'done' || st === 'stopped') && S.eng?.results && !S.doneDismissed) return 'done';
  return 'setup';
}

function render() {
  if (!S.cfg || !S.win) return;
  const view = currentView();
  const app = $('#app');
  const keepScroll = window.scrollY;
  const draft = { v: $('#captcha-in')?.value || '', f: document.activeElement?.id === 'captcha-in', at: S.lastCaptchaAt };
  if (view === 'setup') app.innerHTML = renderSetup();
  else if (view === 'run') app.innerHTML = renderRun();
  else app.innerHTML = renderDone();
  app.dataset.view = view;
  if (view === 'run') {
    renderCaptcha(true);
    const input = $('#captcha-in');
    if (input && draft.at === S.lastCaptchaAt) {
      input.value = draft.v;
      if (draft.f) input.focus();
    }
    renderLogs();
  } else if (view === 'done') renderLogs();
  window.scrollTo(0, keepScroll);
  tick();
}

// ── ① 설정 화면 ──
function renderSetup() {
  const w = S.win;
  const ym = S.viewMonth;
  const thisMonth = w.today.slice(0, 7);
  const kind = monthKind(ym);
  const mstate = S.months[ym] || {};
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const inList = new Set(S.cfg.requests.map((r) => r.date));
  let cells = DOW.map((d, i) => `<span class="dow${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}">${d}</span>`).join('');
  for (let i = 0; i < first; i++) cells += '<span></span>';
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${p2(d)}`;
    const st = mstate[date];
    const off = date < w.today || st === '휴관일' || kind === 'future';
    const cls = ['day', off ? 'off' : '', S.selected.has(date) ? 'sel' : '', inList.has(date) ? 'inlist' : ''].filter(Boolean).join(' ');
    const title = st === '휴관일' ? '휴관일' : date < w.today ? '지난 날짜' : isClosed(date) ? '신청 불가 (지금 신청을 받지 않음)' : inList.has(date) ? '목록에 있음' : '';
    cells += `<button class="${cls}" data-day="${date}" ${off ? 'disabled' : ''} title="${title}">${d}</button>`;
  }
  const openK = kst(w.nextOpenAt);
  const badge =
    kind === 'target'
      ? `<span class="pill info">${openK.m}/${openK.d} 09:00 오픈 · 자동 대기 대상</span>`
      : kind === 'open'
        ? `<span class="pill warn">이미 열린 달 · [지금 예약 시작]으로 시도</span>`
        : `<span class="pill idle">아직 열리지 않는 달</span>`;

  // 회차 칩: 고른 첫 날짜 기준
  const firstSel = [...S.selected].sort()[0];
  let chips = '<p class="muted small">날짜를 고르면 그날 회차가 나옵니다.</p>';
  if (firstSel) {
    const table = S.slots[firstSel];
    if (!table) chips = '<p class="muted small">회차 불러오는 중…</p>';
    else if (!table.length) chips = '<p class="muted small">이날은 회차 정보가 없습니다.</p>';
    else
      chips = `<div class="chips">${table
        .map((s) => `<button class="chip${S.chosen.has(s.start) ? ' on' : ''}" data-chip="${s.start}">${esc(s.name.replace('(주말)', ''))} ${s.start.slice(0, 2)}–${s.end.slice(0, 2)}</button>`)
        .join('')}</div>`;
  }

  const dc = S.cfg.defaultCourts;
  const a = S.cfg.application;
  const reqs = S.cfg.requests;
  const units = reqs.reduce((s, r) => s + (r.count || 1), 0);
  const total = reqs.reduce((s, r) => s + amountOf(r), 0);

  const rows = reqs
    .map((r, i) => {
      const editing = S.editing.has(r._id);
      const warn = rowWarning(r);
      const order = Array.isArray(r.courts) ? r.courts : [];
      return `
      <div class="list-row${editing ? ' editing' : ''}" draggable="true" data-row="${i}">
        <span class="grip" title="끌어서 순서 변경" aria-hidden="true">⋮⋮</span>
        <span class="c-idx">${i + 1}</span>
        <span class="c-date">${dateLabel(r.date)}</span>
        <span class="c-slot">${esc(slotLabel(r.date, startsOf(r)))}${isClosed(r.date) ? ' <span class="pill bad">신청 불가</span>' : ''}</span>
        <span class="c-courts">${esc(rowCourtsText(r))} · ${r.count || 1}면</span>
        <button class="sm" data-edit="${r._id}">${editing ? '접기' : '코트 변경'}</button>
        <button class="icon" data-del="${i}" aria-label="${dateLabel(r.date)} 삭제">✕</button>
      </div>
      ${
        editing
          ? `<div class="row-editor">
          ${courtGrid(order, true, `data-rc="${r._id}" data-c`)}
          <div class="row-actions mt">
            <label class="check"><input type="checkbox" data-rfb="${r._id}" ${r.courtsFallback ? 'checked' : ''}> 다 차면 나머지 코트도 시도</label>
            <button class="link" data-rreset="${r._id}">기본 순서로 되돌리기</button>
            <span class="small muted">면 수 <input type="number" min="1" max="12" value="${r.count || 1}" data-rcount="${r._id}" style="width:56px"></span>
          </div>
        </div>`
          : ''
      }
      ${warn ? `<div class="row-warn">⚠ ${esc(warn)}</div>` : ''}`;
    })
    .join('');

  const errBanner =
    S.eng?.status === 'error' && S.eng.error ? `<div class="notice" style="margin:0 0 12px">지난 실행이 오류로 멈췄습니다: ${esc(S.eng.error)}</div>` : '';
  const stoppedBanner = S.eng?.status === 'stopped' && !S.eng.results ? `<div class="notice" style="margin:0 0 12px">지난 실행을 중지했습니다.</div>` : '';

  return `
  ${errBanner}${stoppedBanner}
  <div class="grid2">
    <section class="card">
      <div class="cal-head">
        <button class="sm" data-month="-1" aria-label="이전 달" ${ym <= thisMonth ? 'disabled' : ''}>‹</button>
        <h2>${y}년 ${m}월</h2>
        <button class="sm" data-month="1" aria-label="다음 달" ${ym >= w.targetMonth ? 'disabled' : ''}>›</button>
      </div>
      <div class="cal-badge">${badge}</div>
      <div class="cal">${cells}</div>
      <div class="row-actions mt"><button class="sm" id="pick-sat">토요일 모두</button><button class="sm" id="pick-sun">일요일 모두</button><button class="sm" id="pick-clear">선택 해제</button></div>
      <h3>시간 고르기</h3>
      ${chips}
      <div class="row-actions">
        <span class="small muted">같은 시간 면 수</span><input type="number" id="add-count" min="1" max="12" value="${S.addCount}" style="width:60px">
        <button id="add-btn" class="${S.selected.size && S.chosen.size ? '' : ''}" style="flex:1">+ ${S.selected.size || 0}일을 목록에 추가</button>
      </div>
    </section>
    <section class="card">
      <h2>기본 코트 순서</h2>
      <p class="small muted" style="margin:0 0 8px">원하는 코트를 순서대로 클릭하세요. 다시 클릭하면 빠집니다.</p>
      ${courtGrid(dc.order, false, 'data-dc')}
      <div class="row-actions mt">
        <label class="check"><input type="checkbox" id="dc-fb" ${dc.fallback ? 'checked' : ''}> 다 차면 나머지 코트도 시도</label>
        ${dc.order.length ? '<button class="link" id="dc-clear">초기화</button>' : ''}
      </div>
      <p class="summary">${esc(defaultOrderText(dc))}</p>
      <h3 style="margin-top:16px">신청서 내용</h3>
      <div class="app-fields">
        <span class="muted">인원</span><span><input type="number" id="ap-users" min="2" max="8" value="${a.users}" style="width:60px"> 명 (2~8)</span>
        <span class="muted">단체</span><span><select id="ap-team"><option value="N" ${a.teamYn !== 'Y' ? 'selected' : ''}>개인</option><option value="Y" ${a.teamYn === 'Y' ? 'selected' : ''}>단체</option></select></span>
        <span class="muted">목적</span><input type="text" id="ap-purpose" maxlength="50" value="${esc(a.purpose)}">
        <span class="muted">대표자명</span><input type="text" id="ap-teamname" maxlength="30" value="${esc(a.teamName)}" placeholder="비우면 회원 이름">
      </div>
      <p class="summary">이름과 휴대전화는 사이트 회원정보를 그대로 씁니다.</p>
    </section>
  </div>
  <section class="card mt">
    <h2>예약 목록 <span class="small muted">(위부터 먼저 시도 · 끌어서 순서 변경)</span></h2>
    <div id="list">${rows || '<div class="empty">달력에서 날짜와 시간을 골라 목록에 추가하세요.</div>'}</div>
    <div class="footer-bar">
      <span class="small muted">${units}건 · ${won(total)} · 캡차 ${units * 2}번</span>
      ${isDirty() ? '<span class="pill warn">저장 안 됨</span>' : ''}
      <span class="spacer"></span>
      <button id="btn-save">저장</button>
      <button id="btn-test" title="제출 직전에서 멈추는 연습">시험 실행</button>
      <button id="btn-now" title="기다리지 않고 지금 실제로 예약">지금 예약 시작</button>
      <button id="btn-wait" class="primary" title="다음 오픈 시각에 자동으로 시작">예약 대기 시작</button>
    </div>
    <div id="msg" class="msg ${S.msg?.kind || ''}">${esc(S.msg?.text || '')}</div>
    ${S.cfg.hasAccount ? '' : '<div class="notice">계정 정보가 없습니다. config/account.example.json을 config/account.json으로 복사해 아이디와 비밀번호를 넣으세요.</div>'}
  </section>`;
}

// ── ② 실행 화면 ──
function statusText(e) {
  if (e.status === 'waiting') return e.phase === 'before-login' ? '예약 대기 중' : '로그인 완료 · 오픈 대기 중';
  if (e.status === 'running') return e.phase === 'login' ? '로그인 중' : '예약 진행 중';
  return '정리 중';
}
function itemPill(it, i) {
  if (!it) return `<span class="pill idle">대기 · ${i}순위</span>`;
  if (it.state === 'done') return resultPill(it.result);
  if (it.step === 'captcha1' || it.step === 'captcha2')
    return `<span class="pill warn">${it.court ? `${it.court}번 · ` : ''}${STEP_LABEL[it.step]} 입력</span>`;
  return `<span class="pill info">${it.court ? `${it.court}번 · ` : ''}${STEP_LABEL[it.step] || '진행 중'}</span>`;
}
function resultPill(r) {
  if (!r) return '';
  const map = {
    success: ['ok', `접수 ${r.rentNo || ''}`],
    'dry-run': ['ok', '시험 완료 (제출 안 함)'],
    none: ['bad', '빈 코트 없음'],
    taken: ['bad', '이미 예약됨'],
    rejected: ['bad', '거절됨'],
    timeout: ['bad', '캡차 시간 초과'],
    limit: ['bad', '신청 한도'],
    unknown: ['warn', '확인 필요'],
    error: ['bad', '오류'],
    stopped: ['idle', '중지됨'],
    skipped: ['idle', '건너뜀'],
    booked: ['ok', '이미 신청함'],
    closed: ['bad', '신청 불가'],
  };
  const [cls, text] = map[r.status] || ['idle', r.status];
  return `<span class="pill ${cls}" title="${esc(r.message || '')}">${esc(text)}</span>`;
}
function bars(it) {
  const k = it?.state === 'done' ? (['success', 'dry-run', 'booked'].includes(it.result?.status) ? 4 : -1) : STEPS.indexOf(it?.step);
  return `<span class="bars">${STEPS.map((_, i) => `<span class="${i < k ? 'done' : i === k ? 'now' : ''}"></span>`).join('')}</span>`;
}

function renderRun() {
  const e = S.eng;
  const okCount = Object.values(e.items).filter((it) => it.state === 'done' && it.result?.status === 'success').length;
  const rows = e.plan
    .map((p, i) => {
      const it = e.items[p.idx];
      const mid =
        it && it.state !== 'done'
          ? `${it.note ? `<span class="small">${esc(it.note)} · </span>` : ''}${bars(it)}`
          : it?.state === 'done'
            ? esc(it.result?.time ? `${it.result.court}번 ${it.result.time}` : it.result?.message || '')
            : `<span class="small">${esc(slotLabel(p.date, p.slots))}</span>`;
      return `<div class="prog-row"><span class="c-date">${dateLabel(p.date)}</span><span class="prog-mid">${mid}</span>${itemPill(it, i + 1)}</div>`;
    })
    .join('');
  const waiting = e.status === 'waiting';
  const countdown = waiting
    ? `<section class="card countdown">
        <div class="muted small">오픈 ${e.openAt ? fmtMD(e.openAt) : ''} · 사전 로그인 ${e.loginAt ? fmtClock(e.loginAt).slice(0, 5) : ''}</div>
        <div class="big" id="cd-remain">--:--:--</div>
        <div class="muted small">이 창과 검은 창(run.cmd 또는 npm run ui)을 닫지 말고, 컴퓨터가 절전 모드로 들어가지 않게 해 두세요.</div>
      </section>`
    : '';
  return `
  <div class="statusbar ${waiting ? 'waiting' : 'running'}">
    <strong>${statusText(e)}</strong>
    <span>서버 시각 <b class="mono js-clock">--:--:--</b></span>
    <span>성공 ${okCount} / ${e.plan.length}</span>
    <span>${e.dryRun ? '시험 실행 (제출 안 함)' : '실제 제출'}</span>
    <span class="spacer"></span>
    <button class="sm danger" id="btn-stop">중지</button>
  </div>
  ${countdown}
  <div class="grid-run ${waiting ? 'mt' : ''}">
    <section class="card">
      <h2>진행 현황</h2>
      ${rows}
      <p class="summary">막대: 시간 체크 · 캡차① · 신청서 · 캡차②</p>
    </section>
    <div class="stack">
      <div id="prompt-slot"></div>
      <div id="captcha-slot"></div>
      <section class="card"><h2>기록</h2><div class="logbox" id="logbox"></div></section>
    </div>
  </div>`;
}

function renderCaptcha(force = false) {
  const slot = $('#captcha-slot');
  if (!slot) return;
  const c = S.eng?.captcha;
  const at = c?.at || 0;
  const isNew = at !== S.lastCaptchaAt;
  if (!force && !isNew) return;
  // 같은 캡차를 다시 그릴 때는 입력 중인 값과 포커스를 지킨다
  const prevVal = !isNew ? $('#captcha-in')?.value || '' : '';
  const hadFocus = !isNew && document.activeElement?.id === 'captcha-in';
  S.lastCaptchaAt = at;
  if (!c) {
    slot.innerHTML = `<section class="card captcha-card waiting"><h2>캡차 입력</h2><p class="muted small" style="margin:0">차례가 오면 여기에 캡차 그림이 나오고 소리로 알려 드립니다.</p></section>`;
  } else {
    slot.innerHTML = `
    <section class="card captcha-card">
      <h2>캡차를 입력하세요</h2>
      <div class="small muted">${esc(c.label)}</div>
      <div class="captcha-img">${c.image ? `<img src="${c.image}" alt="캡차 그림">` : '<span class="muted small">그림을 불러오지 못했습니다. Chrome 창에서 입력하거나 새로고침하세요.</span>'}</div>
      <form class="captcha-input" id="captcha-form" autocomplete="off">
        <input type="text" id="captcha-in" maxlength="6" inputmode="numeric" placeholder="입력 후 Enter" aria-label="캡차 입력" autocomplete="off">
        <button type="button" id="captcha-refresh" aria-label="캡차 새로고침" title="새 그림">↻</button>
      </form>
      <div class="msg err" id="captcha-err"></div>
    </section>`;
    const input = $('#captcha-in');
    input.value = prevVal;
    if (isNew || hadFocus || !document.activeElement || document.activeElement === document.body) input.focus();
    if (isNew) alertUser(c.label);
  }
  renderPrompt();
}

function renderPrompt() {
  const slot = $('#prompt-slot');
  if (!slot) return;
  const p = S.eng?.prompt;
  slot.innerHTML = p
    ? `<section class="card prompt-card"><h2>확인이 필요합니다</h2><p style="margin:0 0 8px">${esc(p.message)}</p><p class="small muted" style="margin:0 0 10px">Chrome 창에서 직접 확인하거나 마무리한 뒤 [계속]을 누르세요. 결과는 예약 목록으로 다시 확인합니다.</p><button class="primary" id="btn-continue">계속</button></section>`
    : '';
}

function renderLogs() {
  const box = $('#logbox');
  if (!box) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.innerHTML = S.logs
    .slice(-120)
    .map((l) => `<div class="${l.level}">${fmtClock(l.at)} ${esc(l.msg)}</div>`)
    .join('');
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ── ③ 완료 화면 ──
function renderDone() {
  const e = S.eng;
  const rows = e.results || [];
  const ok = rows.filter((r) => r.status === 'success');
  const failed = rows.filter((r) => !['success', 'dry-run', 'booked'].includes(r.status));
  const body = rows
    .map((r) => {
      const deadline =
        r.status === 'success'
          ? `<span>${esc(r.state || '심의중')}</span><div class="small muted">관리자 승인 후 48시간 안에 입금</div>`
          : r.status === 'dry-run'
            ? '<span class="muted">제출 안 함</span>'
            : '<span class="muted">-</span>';
      const link = r.status === 'success' && r.rentNo
        ? ` <a href="https://gjcenter.gjcs.or.kr/fmcs/3?rent_no=${encodeURIComponent(r.rentNo)}&comcd=GJCS03&_reg_end=Y&action=reg_read" target="_blank" rel="noopener noreferrer" class="small">상세</a>`
        : '';
      return `<tr><td>${dateLabel(r.date)}</td><td>${esc(r.time || r.request)}</td><td>${r.court ? `${r.court}번` : '-'}</td><td>${resultPill(r)}${link}${r.status !== 'success' && r.message ? `<div class="small muted">${esc(r.message)}</div>` : ''}</td><td>${deadline}</td></tr>`;
    })
    .join('');
  return `
  <div class="statusbar ${e.status === 'stopped' ? '' : 'running'}">
    <strong>${e.status === 'stopped' ? '중지됨' : '끝났습니다'}</strong>
    <span>${e.dryRun ? `시험 완료 ${rows.filter((r) => r.status === 'dry-run').length} / ${rows.length}` : `성공 ${ok.length} / ${rows.length}`}</span>
    <span>${e.dryRun ? '시험 실행 (제출 안 함)' : '실제 제출'}</span>
  </div>
  <section class="card">
    <h2>결과</h2>
    <table class="results">
      <thead><tr><th>날짜</th><th>시간</th><th>코트</th><th>결과</th><th>승인·입금</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
    ${ok.length ? `<div class="notice">신청은 관리자 심의(승인) 대기 상태입니다. <b>관리자가 승인한 뒤 48시간 안에 입금</b>하지 않으면 자동 취소되고, 미납하면 이용이 제한될 수 있습니다. 승인 여부는 사이트 마이페이지에서 확인하세요. 안 쓸 예약은 사이트에서 직접 취소하세요.</div>` : ''}
    <div class="footer-bar">
      <span class="spacer"></span>
      ${failed.length && !e.dryRun ? `<button id="btn-retry">실패한 날짜 다시 시도</button>` : ''}
      <a href="https://gjcenter.gjcs.or.kr/fmcs/3?facilities_type=T" target="_blank" rel="noopener noreferrer"><button>예약 사이트 열기</button></a>
      <button class="primary" id="btn-back">설정 화면으로</button>
    </div>
    <div id="msg" class="msg"></div>
  </section>
  <section class="card mt"><h2>기록</h2><div class="logbox" id="logbox"></div></section>`;
}

// ── 시계 ──
function tick() {
  if (!S.win) return;
  const now = serverNow();
  const clock = fmtClock(now);
  $('#tb-clock').textContent = clock;
  document.querySelectorAll('.js-clock').forEach((el) => (el.textContent = clock));
  const openAt = S.eng?.status === 'waiting' && S.eng.openAt ? S.eng.openAt : S.win.nextOpenAt;
  const ok = kst(S.win.nextOpenAt);
  $('#tb-open').textContent = `다음 오픈 ${ok.m}/${ok.d} (${DOW[ok.dow]}) 09:00 → ${Number(S.win.targetMonth.slice(5))}월 예약`;
  $('#tb-remain').textContent = `오픈까지 ${remainText(openAt - now)}`;
  const cd = $('#cd-remain');
  if (cd) cd.textContent = remainText(openAt - now);
  if (now > S.win.nextOpenAt + 1000 && !S.refreshingWin) {
    S.refreshingWin = true;
    api('/api/window').then((w) => { S.win = w; S.refreshingWin = false; render(); }).catch(() => (S.refreshingWin = false));
  }
}

// ── 알림 ──
let audioCtx;
function beep() {
  try {
    audioCtx = audioCtx || new AudioContext();
    [0, 0.25].forEach((t) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.15;
      o.connect(g).connect(audioCtx.destination);
      o.start(audioCtx.currentTime + t);
      o.stop(audioCtx.currentTime + t + 0.15);
    });
  } catch {
    /* 소리 실패는 무시 */
  }
}
let titleTimer;
function alertUser(label) {
  beep();
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try {
      new Notification('캡차를 입력하세요', { body: label, tag: 'yb-captcha' });
    } catch {
      /* 무시 */
    }
  }
  clearInterval(titleTimer);
  let on = false;
  titleTimer = setInterval(() => {
    if (!S.eng?.captcha) {
      clearInterval(titleTimer);
      document.title = '양벌 테니스 예약';
      return;
    }
    on = !on;
    document.title = on ? '■ 캡차 입력!' : '양벌 테니스 예약';
  }, 800);
}
function askNotify() {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  try {
    audioCtx = audioCtx || new AudioContext();
    audioCtx.resume();
  } catch {
    /* 무시 */
  }
}

// ── 이벤트 ──
async function startRun(mode, dryRun, retryFailed = false) {
  if (S.busy) return;
  if (!retryFailed) {
    if (!S.cfg.requests.length) return setMsg('예약 목록이 비어 있습니다.');
    if (!dryRun && mode === 'now') {
      await loadListMonths(true);
      const n = S.cfg.requests.filter((r) => r.date >= S.win.today && monthKind(r.date.slice(0, 7)) === 'open' && !isClosed(r.date)).length;
      if (!n) return setMsg('지금 예약할 수 있는(이미 열린 달이고 신청을 받는) 날짜가 목록에 없습니다. 다음 오픈 달은 [예약 대기 시작]을 쓰세요.');
      if (!confirm(`이미 열린 달 ${n}건을 지금 실제로 예약합니다. 진행할까요?`)) return;
    }
  }
  S.busy = true;
  askNotify();
  try {
    if (!retryFailed && isDirty()) await save(true);
    setMsg('');
    S.doneDismissed = false;
    S.eng = await api('/api/start', { mode, dryRun, retryFailed });
    render();
  } catch (e) {
    setMsg(e.message);
  } finally {
    S.busy = false;
  }
}

/** 실행이 끝나면 신청을 마친 항목이 빠진 목록을 다시 읽는다 */
async function reloadList() {
  try {
    adoptConfig(await api('/api/config'));
    if (currentView() === 'setup') render();
  } catch (e) {
    setMsg(`예약 목록을 다시 읽지 못했습니다. 새로고침하세요: ${e.message}`);
  }
}

async function addSelected() {
  const dates = [...S.selected].sort();
  if (!dates.length) return setMsg('달력에서 날짜를 먼저 고르세요.');
  if (!S.chosen.size) return setMsg('시간을 고르세요.');
  const starts = [...S.chosen].sort();
  const count = Math.min(12, Math.max(1, Number(S.addCount) || 1));
  const skipped = [];
  let added = 0;
  for (const date of dates) {
    let table;
    try {
      table = await loadSlots(date);
    } catch (e) {
      skipped.push(`${dateLabel(date)} (회차 조회 실패)`);
      continue;
    }
    if (!starts.every((st) => table.some((x) => x.start === st))) {
      skipped.push(`${dateLabel(date)} (그날은 ${starts.join(', ')} 회차가 없음)`);
      continue;
    }
    if (S.cfg.requests.some((r) => r.date === date && startsOf(r).join() === starts.join())) {
      skipped.push(`${dateLabel(date)} (이미 목록에 있음)`);
      continue;
    }
    S.cfg.requests.push({ date, start: starts, courts: 'any', courtsFallback: false, count, _id: rowSeq++ });
    added++;
  }
  S.selected.clear();
  loadListMonths().then(() => currentView() === 'setup' && render());
  setMsg(skipped.length ? `${added}일 추가. 빠진 날짜: ${skipped.join(', ')}` : `${added}일을 목록에 추가했습니다. [저장]을 누르면 반영됩니다.`, skipped.length ? 'err' : 'ok');
  render();
}

function pickDow(dow) {
  const ym = S.viewMonth;
  const [y, m] = ym.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const st = S.months[ym] || {};
  if (monthKind(ym) === 'future') return;
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${p2(d)}`;
    if (dowOf(date) === dow && date >= S.win.today && st[date] !== '휴관일') S.selected.add(date);
  }
  onSelectionChanged();
}

function onSelectionChanged() {
  const first = [...S.selected].sort()[0];
  render();
  if (first && !S.slots[first]) loadSlots(first).then(render).catch((e) => setMsg(`회차 조회 실패: ${e.message}`));
}

function findRow(id) {
  return S.cfg.requests.find((r) => r._id === Number(id));
}

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.day) {
    S.selected.has(d.day) ? S.selected.delete(d.day) : S.selected.add(d.day);
    return onSelectionChanged();
  }
  if (d.month) {
    S.viewMonth = addMonth(S.viewMonth, Number(d.month));
    S.selected.clear();
    render();
    loadMonth(S.viewMonth).then(render).catch((e) => setMsg(`달력 조회 실패: ${e.message}`));
    return;
  }
  if (d.chip) {
    S.chosen.has(d.chip) ? S.chosen.delete(d.chip) : S.chosen.add(d.chip);
    return render();
  }
  if (d.dc) {
    const c = Number(d.dc);
    const o = S.cfg.defaultCourts.order;
    const k = o.indexOf(c);
    k >= 0 ? o.splice(k, 1) : o.push(c);
    return render();
  }
  if (d.rc) {
    const r = findRow(d.rc);
    const c = Number(d.c);
    if (!Array.isArray(r.courts)) r.courts = [];
    const k = r.courts.indexOf(c);
    k >= 0 ? r.courts.splice(k, 1) : r.courts.push(c);
    if (!r.courts.length) r.courts = 'any';
    return render();
  }
  if (d.rreset) {
    const r = findRow(d.rreset);
    r.courts = 'any';
    r.courtsFallback = false;
    return render();
  }
  if (d.edit) {
    const id = Number(d.edit);
    S.editing.has(id) ? S.editing.delete(id) : S.editing.add(id);
    return render();
  }
  if (d.del !== undefined) {
    S.cfg.requests.splice(Number(d.del), 1);
    return render();
  }
  switch (t.id) {
    case 'pick-sat': return pickDow(6);
    case 'pick-sun': return pickDow(0);
    case 'pick-clear': S.selected.clear(); return render();
    case 'dc-clear': S.cfg.defaultCourts.order = []; return render();
    case 'add-btn': return addSelected();
    case 'btn-save':
      try { await save(); } catch (e) { setMsg(e.message); }
      return;
    case 'btn-test': return startRun('now', true);
    case 'btn-now': return startRun('now', false);
    case 'btn-wait': {
      const n = S.cfg.requests.filter((r) => r.date >= S.win.today && monthKind(r.date.slice(0, 7)) === 'target').length;
      if (!n) return setMsg(`${Number(S.win.targetMonth.slice(5))}월(다음 오픈 달) 날짜가 목록에 없습니다.`);
      return startRun('wait', false);
    }
    case 'btn-stop':
      if (!confirm('실행을 중지할까요? 이미 제출된 예약은 그대로 남습니다.')) return;
      api('/api/stop', {}).catch((e) => alert(e.message));
      return;
    case 'btn-continue':
      api('/api/continue', {}).catch((e) => alert(e.message));
      return;
    case 'captcha-refresh':
      api('/api/captcha/refresh', {}).catch(() => {});
      $('#captcha-in')?.focus();
      return;
    case 'btn-retry': return startRun('now', false, true);
    case 'btn-back':
      S.doneDismissed = true;
      return render();
  }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  const a = S.cfg?.application;
  if (t.id === 'dc-fb') S.cfg.defaultCourts.fallback = t.checked;
  else if (t.id === 'add-count') S.addCount = Math.min(12, Math.max(1, Number(t.value) || 1));
  else if (t.id === 'ap-users') a.users = Number(t.value);
  else if (t.id === 'ap-team') a.teamYn = t.value;
  else if (t.id === 'ap-purpose') a.purpose = t.value;
  else if (t.id === 'ap-teamname') a.teamName = t.value;
  else if (t.dataset.rfb) findRow(t.dataset.rfb).courtsFallback = t.checked;
  else if (t.dataset.rcount) findRow(t.dataset.rcount).count = Math.min(12, Math.max(1, Number(t.value) || 1));
  else return;
  render();
});

document.addEventListener('submit', (ev) => {
  if (ev.target.id !== 'captcha-form') return;
  ev.preventDefault();
  const input = $('#captcha-in');
  const v = input.value.trim();
  if (!v) {
    $('#captcha-err').textContent = '캡차를 입력하세요.';
    return;
  }
  input.disabled = true;
  api('/api/captcha', { value: v }).catch((e) => {
    input.disabled = false;
    $('#captcha-err').textContent = e.message;
  });
});
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'captcha-in') $('#captcha-err').textContent = '';
});

// 끌어서 순서 바꾸기
let dragFrom = null;
document.addEventListener('dragstart', (ev) => {
  const row = ev.target.closest?.('.list-row');
  if (!row) return;
  dragFrom = Number(row.dataset.row);
  row.classList.add('dragging');
  ev.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragover', (ev) => {
  const row = ev.target.closest?.('.list-row');
  if (dragFrom === null || !row) return;
  ev.preventDefault();
  document.querySelectorAll('.list-row.over').forEach((r) => r.classList.remove('over'));
  row.classList.add('over');
});
document.addEventListener('drop', (ev) => {
  const row = ev.target.closest?.('.list-row');
  if (dragFrom === null || !row) return;
  ev.preventDefault();
  const to = Number(row.dataset.row);
  const list = S.cfg.requests;
  const [moved] = list.splice(dragFrom, 1);
  list.splice(to, 0, moved);
  dragFrom = null;
  render();
});
document.addEventListener('dragend', () => {
  dragFrom = null;
  document.querySelectorAll('.dragging, .over').forEach((r) => r.classList.remove('dragging', 'over'));
});

window.addEventListener('beforeunload', (ev) => {
  if (isDirty() && currentView() === 'setup') {
    ev.preventDefault();
    ev.returnValue = '';
  }
});

// ── 서버 이벤트 (SSE) ──
function connect() {
  const es = new EventSource(`/events?t=${encodeURIComponent(TOKEN)}`);
  es.addEventListener('hello', (e) => {
    $('#conn').hidden = true;
    const st = JSON.parse(e.data);
    S.logs = st.logs || [];
    delete st.logs;
    const prevView = S.eng && currentView();
    S.eng = st;
    if (prevView !== currentView() || !$('#app').dataset.view) render();
    else renderCaptcha(true);
  });
  es.addEventListener('state', (e) => {
    const before = currentView();
    const prevStatus = S.eng?.status;
    S.eng = { ...S.eng, ...JSON.parse(e.data) };
    if (prevStatus !== S.eng.status && ['done', 'stopped'].includes(S.eng.status)) {
      S.doneDismissed = false;
      if (!S.eng.dryRun) reloadList();
    }
    if (before !== currentView() || currentView() !== 'setup') render();
  });
  es.addEventListener('item', (e) => {
    const it = JSON.parse(e.data);
    S.eng.items = { ...S.eng.items, [it.idx]: it };
    if (currentView() === 'run') render();
  });
  es.addEventListener('captcha', (e) => {
    S.eng.captcha = JSON.parse(e.data);
    renderCaptcha();
  });
  es.addEventListener('prompt', (e) => {
    S.eng.prompt = JSON.parse(e.data);
    if (S.eng.prompt) beep();
    renderPrompt();
  });
  es.addEventListener('log', (e) => {
    S.logs.push(JSON.parse(e.data));
    if (S.logs.length > 300) S.logs.shift();
    renderLogs();
  });
  es.onerror = () => {
    $('#conn').hidden = false;
  };
}

// ── 시작 ──
async function init() {
  if (!TOKEN) {
    $('#app').innerHTML = '<p class="pad">주소에 토큰이 없습니다. 터미널에 표시된 주소로 여세요.</p>';
    return;
  }
  try {
    const [cfg, win] = await Promise.all([api('/api/config'), api('/api/window')]);
    adoptConfig(cfg);
    S.win = win;
    S.viewMonth = win.targetMonth;
    $('#tb-account').innerHTML = cfg.hasAccount ? '<span class="pill ok">계정 설정됨</span>' : '<span class="pill bad">계정 없음</span>';
    connect();
    render();
    loadMonth(S.viewMonth).then(render).catch((e) => setMsg(`달력 조회 실패: ${e.message}`));
    loadListMonths().then(() => currentView() === 'setup' && render());
    // 목록에 있는 날짜의 회차(이름·금액) 미리 불러오기
    const dates = [...new Set(cfg.requests.map((r) => r.date))].filter((d) => d >= win.today);
    Promise.all(dates.map((d) => loadSlots(d).catch(() => null))).then(() => currentView() === 'setup' && render());
    setInterval(tick, 1000);
  } catch (e) {
    $('#app').innerHTML = `<p class="pad">불러오지 못했습니다: ${esc(e.message)}</p>`;
  }
}
init();
