// 예약 흐름 공통 부분: 브라우저 실행, 오픈 대기, 순서대로 예약.
// 터미널 모드(index.js)와 대시보드 모드(engine.js)가 함께 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright';
import { ROOT, readRequestsFile, writeRequestsFile } from './config.js';
import { createApi, timePageUrl, takenKey, isClosedState } from './site.js';
import { findCandidates, describeRequest, countBooked, removeFinished } from './planner.js';
import { login, getMemNo } from './auth.js';
import { installCaptchaHook } from './captcha.js';
import { reserveOne } from './reserver.js';
import { sleepUntil, serverNow, waitForOpen } from './scheduler.js';

export const OK_STATUSES = new Set(['success', 'dry-run', 'booked']);

export class StopError extends Error {
  constructor() {
    super('중지됨');
    this.name = 'StopError';
  }
}

/** 중지 신호: abort() 하면 aborted=true, 'abort' 이벤트 */
export function createStopSignal() {
  const em = new EventEmitter();
  em.aborted = false;
  em.abort = () => {
    if (em.aborted) return;
    em.aborted = true;
    em.emit('abort');
  };
  return em;
}

export function checkStop(ctx) {
  if (ctx.signal?.aborted) throw new StopError();
}

/**
 * 예약 전용 프로필에서 비밀번호 저장 제안·유출 경고 팝업을 끈다.
 * 로그인 직후 Chrome이 띄우는 이 팝업이 마우스 입력을 가로채 체크박스·버튼 클릭이 먹히지 않았다.
 * (사용자의 평소 Chrome 프로필은 건드리지 않는다)
 */
function disablePasswordPopups(userDataDir, log) {
  const file = path.join(userDataDir, 'Default', 'Preferences');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const prefs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    prefs.credentials_enable_service = false;
    prefs.credentials_enable_autosignin = false;
    prefs.profile = { ...(prefs.profile || {}), password_manager_enabled: false, password_manager_leak_detection: false };
    fs.writeFileSync(file, JSON.stringify(prefs));
  } catch (e) {
    log.warn(`브라우저 프로필 설정을 바꾸지 못했습니다 (비밀번호 팝업이 뜰 수 있음): ${e.message}`);
  }
}

const POPUP_FLAGS = '--disable-features=PasswordLeakDetection,PasswordManagerOnboarding,PasswordCheck,AutofillServerCommunication';

export async function launchBrowser(settings, log) {
  const userDataDir = path.join(ROOT, '.auth', 'profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  disablePasswordPopups(userDataDir, log);
  const channels = [...new Set([settings.browserChannel, 'chrome', 'msedge', undefined])];
  let lastErr;
  for (const channel of channels) {
    try {
      const context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        channel,
        viewport: null,
        slowMo: settings.slowMo || 0,
        args: ['--start-maximized', POPUP_FLAGS],
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
      });
      log.info(`브라우저 실행: ${channel || 'playwright chromium'}`);
      return context;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`브라우저를 실행하지 못했습니다: ${lastErr?.message}`);
}

/**
 * 브라우저를 띄우고 예약에 필요한 것을 묶은 ctx를 만든다.
 * extra: { term, ui, signal, emit, dryRun, observe, ... }
 */
export async function createBrowserSession({ settings, log }) {
  const context = await launchBrowser(settings, log);
  const page = context.pages()[0] || (await context.newPage());
  const dialogs = [];
  page.on('dialog', async (d) => {
    const message = d.message();
    dialogs.push({ type: d.type(), message, at: Date.now() });
    log.info(`[사이트 알림/${d.type()}] ${message}`);
    try {
      if (d.type() === 'confirm' && /로그인|취소/.test(message)) await d.dismiss();
      else await d.accept();
    } catch {
      /* 이미 닫힘 */
    }
  });
  const hook = await installCaptchaHook(context);
  const api = createApi(context.request);
  return { context, page, dialogs, hook, api };
}

export async function fetchTables(api, date, courts, log) {
  const results = await Promise.all(
    courts.map(async (court) => {
      try {
        return [court, await api.timeTable(date, String(24 + court))];
      } catch (e) {
        log.warn(`${court}번 코트 시간표 조회 실패: ${e.message}`);
        return [court, []];
      }
    }),
  );
  return new Map(results);
}

export async function reserveForRequest(ctx, req, idx, total) {
  const tried = new Set();
  let errors = 0;
  const emitItem = (data) => ctx.emit?.('item', { idx, ...data });
  emitItem({ state: 'active', step: 'search', court: null });
  // 09:00 오픈을 기다린 예약은 날짜마다 조금 늦게 열릴 수 있어 달력 상태로 건너뛰지 않는다
  if (ctx.now) {
    const day = (await ctx.api.monthState(req.date, '25').catch(() => [])).find((x) => x.date === req.date);
    if (isClosedState(day?.state_nm)) {
      ctx.log.warn(`[${idx}/${total}] ${describeRequest(req)}: 지금은 신청할 수 없는 날짜 (${day.state_nm})`);
      return { req, status: 'closed', message: `지금은 신청할 수 없는 날짜 (${day.state_nm})` };
    }
  }
  for (let round = 0; round < 12; round++) {
    checkStop(ctx);
    const tables = await fetchTables(ctx.api, req.date, req.courts, ctx.log);
    const cands = findCandidates(req, tables, ctx.taken).filter((c) => !tried.has(c.place));
    if (cands.length === 0) return { req, status: 'none', message: '조건에 맞는 빈 코트 없음' };

    const cand = cands[0];
    tried.add(cand.place);
    const label = `[${idx}/${total}] ${cand.date} ${cand.label} ${cand.court}번 코트`;
    ctx.log.step(`${label} 예약 시도 (남은 후보 ${cands.length - 1}개)`);
    ctx.step = (step) => emitItem({ state: 'active', step, court: cand.court, label: cand.label });
    ctx.step('check');

    let r;
    try {
      r = await reserveOne(ctx, cand, label);
      if (r.status === 'relogin') {
        ctx.log.warn('로그인이 풀려 다시 로그인합니다.');
        await login(ctx);
        r = await reserveOne(ctx, cand, label);
      }
    } catch (e) {
      if (e instanceof StopError) throw e;
      const msg = String(e.message || e).split('\n')[0];
      r = { status: 'error', message: msg };
      ctx.log.error(`${label} 오류: ${msg}`);
      ctx.log.debug(e.stack || '');
    } finally {
      ctx.step = undefined;
    }

    if (r.status === 'stopped') throw new StopError();
    if (OK_STATUSES.has(r.status)) {
      cand.timeNos.forEach((t) => ctx.taken.add(takenKey(cand.date, cand.place, t)));
      if (r.status === 'success') ctx.log.ok(`${label} 예약 성공! 접수번호 ${r.rentNo || '?'} (${r.state || ''})`);
      return { req, cand, ...r };
    }

    ctx.log.warn(`${label} 실패: ${r.status} ${r.message || ''}`);
    emitItem({ state: 'active', step: 'search', court: cand.court, note: `${cand.court}번 ${r.status === 'taken' ? '차 있음' : '실패'}` });
    if (r.status === 'error') {
      errors++;
      if (errors >= 2) return { req, cand, ...r, message: `오류 반복으로 중단: ${r.message}` };
    }
    if (r.status === 'taken' || r.status === 'rejected' || r.status === 'error') {
      cand.timeNos.forEach((t) => ctx.taken.add(takenKey(cand.date, cand.place, t)));
      continue; // 다음 후보 코트
    }
    return { req, cand, ...r }; // timeout, limit, unknown → 이 요청은 중단
  }
  return { req, status: 'none', message: '시도 횟수 초과' };
}

/**
 * 이미 신청해 둔 면 수를 ctx.booked에 담는다 (중복 예약 방지).
 * 확인하지 못하면, 바로 시작하는 실행은 멈추고 오픈을 기다리는 실행은 알리고 계속한다.
 */
export async function loadBooked(ctx) {
  ctx.booked = new Map();
  if (ctx.dryRun) return;
  try {
    if (!ctx.memNo) throw new Error('회원번호를 확인하지 못함');
    const rents = await ctx.api.rentList(ctx.memNo);
    // "2부"처럼 회차로 적은 요청은 그날 시간표에서 시작 시각을 찾는다
    const reqs = await Promise.all(
      ctx.requests.map(async (r) => {
        if (r.slots.every((s) => s.start)) return r;
        const table = await ctx.api.timeTable(r.date, '25');
        return { ...r, slots: r.slots.map((s) => (s.start ? s : { start: table.find((x) => x.time_nm === s.part || String(x.time_nm).startsWith(`${s.part}(`))?.start })) };
      }),
    );
    ctx.booked = countBooked(reqs, rents);
    for (const r of ctx.requests) if (ctx.booked.get(r.id)) ctx.log.info(`${describeRequest(r)}: 이미 ${ctx.booked.get(r.id)}면을 신청해 두어 그만큼 건너뜁니다.`);
  } catch (e) {
    const msg = String(e.message || e).split('\n')[0];
    if (ctx.now) throw new Error(`이미 신청한 예약을 확인하지 못해 시작하지 않았습니다. 잠시 뒤 다시 시도하세요. (${msg})`);
    ctx.log.warn(`이미 신청한 예약을 확인하지 못했습니다. 그대로 진행합니다: ${msg}`);
  }
}

/** 모두 신청한 항목을 requests.json에서 뺀다. 뺀 건수를 돌려준다 */
export function dropFinished(ctx, results) {
  if (ctx.dryRun) return 0;
  try {
    const list = readRequestsFile();
    const left = removeFinished(list, results);
    if (left.length < list.length) {
      writeRequestsFile(left);
      ctx.log.info(`신청을 마친 ${list.length - left.length}건을 예약 목록에서 뺐습니다.`);
    }
    return list.length - left.length;
  } catch (e) {
    ctx.log.warn(`예약 목록을 정리하지 못했습니다: ${e.message}`);
    return 0;
  }
}

/** 요청 목록을 화면에 보여 줄 순서대로 펼친다 (면 수만큼) */
export function expandPlan(requests) {
  const plan = [];
  let idx = 0;
  for (const req of requests) {
    for (let n = 0; n < req.count; n++) {
      idx++;
      plan.push({ idx, reqId: req.id, n, date: req.date, slots: req.slots.map((s) => s.start || s.part), desc: describeRequest(req) });
    }
  }
  return plan;
}

/** 결과 한 건을 화면/파일용으로 정리 */
export function resultRow(r, idx) {
  return {
    idx,
    reqId: r.req.id,
    request: describeRequest(r.req),
    date: r.cand?.date || r.req.date,
    status: r.status,
    court: r.cand?.court,
    time: r.cand?.label,
    amount: r.cand?.amount,
    rentNo: r.rentNo,
    state: r.state,
    message: r.message,
    at: r.at || Date.now(),
  };
}

export async function runAll(ctx) {
  const total = ctx.requests.reduce((s, r) => s + r.count, 0);
  const results = [];
  let idx = 0;
  for (const req of ctx.requests) {
    for (let n = 0; n < req.count; n++) {
      idx++;
      if (ctx.signal?.aborted) {
        results.push({ req, status: 'stopped', message: '중지됨', idx });
        continue;
      }
      let r;
      try {
        if (n < (ctx.booked?.get(req.id) || 0)) r = { req, status: 'booked', message: '이미 신청한 예약이 있어 건너뜀' };
        else r = await reserveForRequest(ctx, req, idx, total);
      } catch (e) {
        if (!(e instanceof StopError)) throw e;
        r = { req, status: 'stopped', message: '중지됨' };
      }
      r.idx = idx;
      r.at = Date.now();
      results.push(r);
      ctx.emit?.('item', { idx, state: 'done', result: resultRow(r, idx) });
      if (ctx.observe) await ctx.term.ask(`\n[관찰 모드] 결과: ${r.status} ${r.message || ''}\n다음 건으로 진행하려면 Enter`);
      if (!OK_STATUSES.has(r.status)) {
        // 같은 요청의 추가 면은 시도하지 않음
        for (let k = n + 1; k < req.count; k++) {
          idx++;
          const skip = { req, status: 'skipped', message: '앞의 면을 잡지 못해 건너뜀', idx, at: Date.now() };
          results.push(skip);
          ctx.emit?.('item', { idx, state: 'done', result: resultRow(skip, idx) });
        }
        break;
      }
    }
  }
  return results;
}

/**
 * 로그인 → 오픈 1분 전까지 세션 유지 → 오픈 시각까지 대기 → (now가 아니면) 오픈 확인.
 * quiet: 터미널 카운트다운을 찍지 않음 (대시보드 모드)
 */
export async function loginAndHold(ctx, { openAt, offset, now, quiet = false }) {
  const { api, log, page, settings } = ctx;
  const nl = () => !quiet && process.stdout.write('\n');
  checkStop(ctx);
  await login(ctx);
  ctx.memNo = await getMemNo(page);
  if (!ctx.memNo) log.warn('회원번호를 확인하지 못했습니다. 예약 목록 확인이 동작하지 않을 수 있습니다.');
  ctx.now = !!now;
  await loadBooked(ctx);
  ctx.payNotice = await api.payNotice().catch(() => '');
  ctx.emit?.('phase', { phase: 'logged-in' });

  const waitPage = timePageUrl(ctx.requests[0].date, '25');
  while (serverNow(offset) < openAt - 60000) {
    const next = Math.min(openAt - 60000, serverNow(offset) + settings.keepAliveSeconds * 1000);
    await sleepUntil(next, offset, { log, label: '오픈까지', quiet, signal: ctx.signal });
    checkStop(ctx);
    if (serverNow(offset) >= openAt - 60000) break;
    await page.goto(waitPage, { waitUntil: 'domcontentloaded' }).catch(() => {});
    if (!(await api.checkLogin().catch(() => false))) {
      nl();
      log.warn('세션이 만료되어 다시 로그인합니다.');
      await login(ctx);
    }
  }
  if (serverNow(offset) < openAt) {
    if (!(await api.checkLogin().catch(() => false))) {
      nl();
      await login(ctx);
    }
    await sleepUntil(openAt, offset, { log, label: '오픈까지', quiet, signal: ctx.signal });
    checkStop(ctx);
    nl();
  }

  if (!now) {
    const opened = await waitForOpen(api, ctx.requests[0].date, { log, maxSeconds: settings.openPollSeconds, signal: ctx.signal });
    checkStop(ctx);
    if (!opened) log.warn('오픈을 확인하지 못했지만 예약을 시도합니다.');
  }
}
