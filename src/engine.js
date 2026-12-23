// 대시보드용 예약 엔진: 실행 상태를 들고 있고, 변화를 이벤트로 알린다.
// 캡차는 사람이 대시보드(또는 브라우저)에서 직접 입력한다. 자동으로 풀지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { request as pwRequest } from 'playwright';
import { loadConfig, ROOT } from './config.js';
import { createApi, isClosedState } from './site.js';
import { describeRequest } from './planner.js';
import { measureServerOffset, serverNow, sleepUntil } from './scheduler.js';
import { bookingWindow, fmtKST } from './time.js';
import {
  OK_STATUSES, StopError, dropFinished, checkStop, createStopSignal, createBrowserSession,
  expandPlan, loginAndHold, resultRow, runAll,
} from './flow.js';

const MAX_LOGS = 300;

export async function createEngine({ log }) {
  const em = new EventEmitter();
  em.setMaxListeners(50);

  // 로그인 없이 쓰는 조회 전용 연결 (달력, 회차, 서버 시각)
  const publicReq = await pwRequest.newContext();
  const publicApi = createApi(publicReq);

  const snap = {
    status: 'idle', // idle | waiting | running | done | stopped | error
    phase: '',
    mode: null, // wait | now
    dryRun: null,
    openAt: null,
    loginAt: null,
    offset: 0,
    plan: [],
    items: {},
    captcha: null,
    prompt: null,
    results: null,
    payNotice: '',
    error: '',
    startedAt: null,
    finishedAt: null,
    logs: [],
  };

  const emitState = () => em.emit('state', publicState());
  const set = (patch) => {
    Object.assign(snap, patch);
    emitState();
  };

  log.listen((e) => {
    snap.logs.push(e);
    if (snap.logs.length > MAX_LOGS) snap.logs.shift();
    em.emit('log', e);
  });

  // 서버 시각
  async function syncClock() {
    try {
      const { offset } = await measureServerOffset(publicApi, log);
      snap.offset = offset;
      emitState();
    } catch (e) {
      log.warn(`서버 시각 동기화 실패: ${e.message}`);
    }
    return snap.offset;
  }

  // 캡차 다리: waitForCaptcha가 그림을 보내고, 대시보드 입력을 받는다
  const ui = new EventEmitter();
  ui.showCaptcha = ({ label, image }) => {
    snap.captcha = { label, image, at: Date.now() };
    em.emit('captcha', snap.captcha);
  };
  ui.clearCaptcha = () => {
    if (!snap.captcha) return;
    snap.captcha = null;
    em.emit('captcha', null);
  };

  // 사람 확인이 필요할 때 (holdForHuman): 대시보드에 [계속] 버튼을 띄운다
  let promptResolve = null;
  const term = {
    nextLine(reason) {
      return new Promise((resolve) => {
        promptResolve = resolve;
        snap.prompt = { message: reason || '확인이 필요합니다', at: Date.now() };
        em.emit('prompt', snap.prompt);
      });
    },
    ask(message) {
      return this.nextLine(message);
    },
    close() {},
  };
  function resolvePrompt() {
    if (!promptResolve) return;
    const r = promptResolve;
    promptResolve = null;
    snap.prompt = null;
    em.emit('prompt', null);
    r('');
  }

  // 브라우저는 한 번 띄우면 다음 실행에도 다시 쓴다
  let session = null;
  async function ensureSession(settings) {
    if (session && !session.closed) return session;
    const s = await createBrowserSession({ settings, log });
    s.closed = false;
    s.context.on('close', () => {
      s.closed = true;
    });
    session = s;
    return s;
  }

  let signal = null;
  let running = false;
  let starting = false;
  let lastFailed = []; // 지난 실행에서 다 잡지 못한 요청. 목록 번호가 바뀌어도 맞게 요청 자체를 들고 있는다

  function onCtxEvent(type, data) {
    if (type === 'item') {
      const prev = snap.items[data.idx] || {};
      snap.items[data.idx] = { ...prev, ...data };
      em.emit('item', snap.items[data.idx]);
    } else if (type === 'phase') {
      set({ phase: data.phase });
    }
  }

  /** 실행할 요청 고르기. 이유와 함께 빠진 것도 돌려준다 */
  function selectRequests(requests, mode, dryRun, win) {
    const sel = [];
    const skipped = [];
    for (const r of requests) {
      const month = r.date.slice(0, 7);
      let why = '';
      if (r.date < win.today) why = '지난 날짜';
      else if (mode === 'wait' && month !== win.targetMonth) {
        why = month <= win.openMonth ? '이미 열린 달 ([지금 예약 시작]으로 시도)' : '아직 열리지 않는 달';
      } else if (mode === 'now' && !dryRun && month > win.openMonth) why = '아직 열리지 않은 달 ([예약 대기 시작]으로 시도)';
      if (why) skipped.push({ req: r, why });
      else sel.push(r);
    }
    return { sel, skipped };
  }

  function saveResults(rows) {
    try {
      const file = path.join(log.dir, `result-${log.stamp}-${Date.now()}.json`);
      fs.writeFileSync(file, JSON.stringify(rows, null, 2));
      log.info(`결과 저장: ${path.relative(ROOT, file)}`);
    } catch (e) {
      log.warn(`결과 저장 실패: ${e.message}`);
    }
  }

  /**
   * 실행 시작. 설정 파일을 새로 읽는다.
   * mode: 'wait'(다음 오픈까지 기다림) | 'now'(바로 시작)
   */
  async function start(opts) {
    if (starting) throw new Error('이미 실행을 시작하는 중입니다.');
    starting = true;
    try {
      return await begin(opts);
    } finally {
      starting = false;
    }
  }

  async function begin({ mode, dryRun, retryFailed = false }) {
    if (running) throw new Error('이미 실행 중입니다. 먼저 중지하세요.');
    if (!['wait', 'now'].includes(mode)) throw new Error('mode는 wait 또는 now');
    if (retryFailed) mode = 'now';
    const { settings, account, requests: fileRequests } = loadConfig([]);
    const requests = retryFailed ? lastFailed : fileRequests;
    settings.dryRun = !!dryRun;

    if (!requests.length) throw new Error('다시 시도할 실패 항목이 없습니다.');

    const win = bookingWindow(serverNow(snap.offset), settings.openAt);
    const { sel, skipped } = selectRequests(requests, mode, settings.dryRun, win);
    if (mode === 'now') {
      // 이미 열린 달이라도 지금 신청을 받지 않는 날짜는 뺀다 (조회하지 못하면 그대로 두고 예약 직전에 다시 확인)
      const states = await Promise.all(
        sel.map((r) => publicApi.monthState(r.date, '25').then((rows) => rows.find((x) => x.date === r.date)?.state_nm).catch(() => '')),
      );
      for (let i = sel.length - 1; i >= 0; i--) {
        if (isClosedState(states[i])) skipped.push({ req: sel.splice(i, 1)[0], why: `지금은 신청할 수 없는 날짜 (${states[i]})` });
      }
    }
    if (!sel.length) {
      const why = skipped.length ? skipped.map((s) => `${s.req.date} ${s.why}`).join(', ') : '예약 목록이 비어 있습니다';
      throw new Error(`실행할 예약이 없습니다: ${why}`);
    }

    running = true;
    signal = createStopSignal();
    const openAt = mode === 'wait' ? win.nextOpenAt : null;
    set({
      status: mode === 'wait' ? 'waiting' : 'running',
      phase: mode === 'wait' ? 'before-login' : 'login',
      mode,
      dryRun: settings.dryRun,
      openAt,
      loginAt: openAt ? openAt - settings.preLoginMinutes * 60000 : null,
      plan: expandPlan(sel),
      items: {},
      captcha: null,
      prompt: null,
      results: null,
      error: '',
      startedAt: Date.now(),
      finishedAt: null,
    });
    log.step(
      `${mode === 'wait' ? '예약 대기 시작' : '지금 예약 시작'} · ${settings.dryRun ? '시험(제출 안 함)' : '실제 제출'} · ${sel.length}건`,
    );
    sel.forEach((r) => log.info(`요청 #${r.id}: ${describeRequest(r)}`));
    skipped.forEach((s) => log.warn(`제외: ${describeRequest(s.req)} — ${s.why}`));

    run({ mode, settings, account, sel, win }).catch(() => {});
    return publicState();
  }

  async function run({ mode, settings, account, sel, win }) {
    try {
      let offset = await syncClock();
      let openAt = mode === 'wait' ? win.nextOpenAt : serverNow(offset);
      const loginAt = openAt - settings.preLoginMinutes * 60000;
      if (mode === 'wait') {
        log.info(`오픈 ${fmtKST(openAt)} · 사전 로그인 ${fmtKST(loginAt)} (KST)`);
        if (serverNow(offset) < loginAt) {
          // 오래 기다리는 동안 하루에 한 번 서버 시각을 다시 맞춘다
          while (serverNow(offset) < loginAt - 5 * 60000) {
            await sleepUntil(Math.min(loginAt - 5 * 60000, serverNow(offset) + 24 * 3600 * 1000), offset, { quiet: true, signal });
            if (signal.aborted) throw new StopError();
            offset = await syncClock();
          }
          await sleepUntil(loginAt, offset, { quiet: true, signal });
          if (signal.aborted) throw new StopError();
        }
        offset = await syncClock();
      }

      const s = await ensureSession(settings);
      const ctx = {
        ...s,
        term,
        ui,
        signal,
        log,
        settings,
        account,
        requests: sel,
        dryRun: settings.dryRun,
        observe: false,
        taken: new Set(),
        memNo: '',
        payNotice: '',
        emit: onCtxEvent,
      };
      set({ phase: 'login' });
      await loginAndHold(ctx, { openAt, offset, now: mode !== 'wait', quiet: true });
      checkStop(ctx);

      set({ status: 'running', phase: 'reserving', payNotice: ctx.payNotice });
      log.step('예약 시작');
      const results = await runAll(ctx);
      const rows = results.map((r) => resultRow(r, r.idx));
      lastFailed = sel.filter((q) => results.some((r) => r.req === q && !OK_STATUSES.has(r.status)));
      dropFinished(ctx, results);
      saveResults(rows);
      const ok = rows.filter((r) => r.status === 'success').length;
      const dry = rows.filter((r) => r.status === 'dry-run').length;
      log.ok(dry ? `끝: 시험 완료 ${dry} / ${rows.length} (제출 안 함)` : `끝: 성공 ${ok} / ${rows.length}`);
      set({ status: signal.aborted ? 'stopped' : 'done', phase: '', results: rows, finishedAt: Date.now() });
    } catch (e) {
      if (e instanceof StopError || signal?.aborted) {
        log.warn('중지했습니다.');
        set({ status: 'stopped', phase: '', finishedAt: Date.now() });
      } else {
        log.error(`중단: ${String(e.message || e).split('\n')[0]}`);
        log.debug(e.stack || '');
        set({ status: 'error', phase: '', error: String(e.message || e).split('\n')[0], finishedAt: Date.now() });
      }
    } finally {
      ui.clearCaptcha();
      resolvePrompt();
      running = false;
      emitState();
    }
  }

  function stop() {
    if (!running || !signal) return false;
    log.warn('중지 요청을 받았습니다. 지금 단계를 정리하고 멈춥니다. (이미 제출된 예약은 그대로 남습니다)');
    signal.abort();
    resolvePrompt();
    return true;
  }

  function publicState() {
    const { logs, ...rest } = snap;
    return { ...rest, running };
  }

  async function shutdown() {
    if (running) stop();
    await session?.context.close().catch(() => {});
    await publicReq.dispose().catch(() => {});
  }

  syncClock();

  return {
    events: em,
    publicApi,
    state: () => ({ ...publicState(), logs: snap.logs.slice(-150) }),
    offset: () => snap.offset,
    start,
    stop,
    submitCaptcha: (value) => ui.emit('submit', value),
    refreshCaptcha: () => ui.emit('refresh'),
    continuePrompt: resolvePrompt,
    shutdown,
  };
}
