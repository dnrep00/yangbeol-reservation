#!/usr/bin/env node
// 양벌 테니스 돔 예약 도우미 — 진입점
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { loadConfig, ConfigError, ROOT } from './config.js';
import { createLogger } from './logger.js';
import { createApi, timePageUrl, takenKey, placeToCourt } from './site.js';
import { findCandidates, describeRequest } from './planner.js';
import { login, getMemNo } from './auth.js';
import { createTerminal, installCaptchaHook } from './captcha.js';
import { reserveOne } from './reserver.js';
import { measureServerOffset, sleepUntil, serverNow, waitForOpen } from './scheduler.js';
import { computeOpenAt, openedMonth, fmtKST } from './time.js';

const HELP = `
양벌 테니스 돔 예약 도우미

  npm start                      설정대로 매월 18일 09:00 오픈을 기다렸다가 예약
  npm start -- --now             기다리지 않고 바로 예약 (취소분 잡기)
  npm start -- --dry-run         신청서 입력까지만 하고 제출하지 않음
  npm start -- --submit          settings.json의 dryRun 값과 관계없이 실제 제출
  npm start -- --observe         한 건 끝날 때마다 Enter를 눌러야 다음 건 진행
  npm start -- --at "2027-01-18 09:00"   오픈 시각 직접 지정 (KST)
  npm start -- --req "2027-01-09 08:00 any" --req "2027-01-09 10:00,12:00 5,6 x1"
                                 requests.json 대신 명령줄로 예약 목록 지정
  npm run check                  로그인·조회만 확인 (예약하지 않음)

캡차는 사람이 직접 입력합니다. 브라우저의 캡차 입력란에 입력하고 Enter.
`;

const OK_STATUSES = new Set(['success', 'dry-run']);

async function launchBrowser(settings, log) {
  const userDataDir = path.join(ROOT, '.auth', 'profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const channels = [...new Set([settings.browserChannel, 'chrome', 'msedge', undefined])];
  let lastErr;
  for (const channel of channels) {
    try {
      const context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        channel,
        viewport: null,
        slowMo: settings.slowMo || 0,
        args: ['--start-maximized'],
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

async function fetchTables(api, date, courts, log) {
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

async function reserveForRequest(ctx, req, idx, total) {
  const tried = new Set();
  let errors = 0;
  for (let round = 0; round < 12; round++) {
    const tables = await fetchTables(ctx.api, req.date, req.courts, ctx.log);
    const cands = findCandidates(req, tables, ctx.taken).filter((c) => !tried.has(c.place));
    if (cands.length === 0) return { req, status: 'none', message: '조건에 맞는 빈 코트 없음' };

    const cand = cands[0];
    tried.add(cand.place);
    const label = `[${idx}/${total}] ${cand.date} ${cand.label} ${cand.court}번 코트`;
    ctx.log.step(`${label} 예약 시도 (남은 후보 ${cands.length - 1}개)`);

    let r;
    try {
      r = await reserveOne(ctx, cand, label);
      if (r.status === 'relogin') {
        ctx.log.warn('로그인이 풀려 다시 로그인합니다.');
        await login(ctx);
        r = await reserveOne(ctx, cand, label);
      }
    } catch (e) {
      const msg = String(e.message || e).split('\n')[0];
      r = { status: 'error', message: msg };
      ctx.log.error(`${label} 오류: ${msg}`);
      ctx.log.debug(e.stack || '');
    }

    if (OK_STATUSES.has(r.status)) {
      cand.timeNos.forEach((t) => ctx.taken.add(takenKey(cand.date, cand.place, t)));
      if (r.status === 'success') ctx.log.ok(`${label} 예약 성공! 접수번호 ${r.rentNo || '?'} (${r.state || ''})`);
      return { req, cand, ...r };
    }

    ctx.log.warn(`${label} 실패: ${r.status} ${r.message || ''}`);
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

async function runAll(ctx) {
  const total = ctx.requests.reduce((s, r) => s + r.count, 0);
  const results = [];
  let idx = 0;
  for (const req of ctx.requests) {
    for (let n = 0; n < req.count; n++) {
      idx++;
      const r = await reserveForRequest(ctx, req, idx, total);
      results.push(r);
      if (ctx.observe) await ctx.term.ask(`\n[관찰 모드] 결과: ${r.status} ${r.message || ''}\n다음 건으로 진행하려면 Enter`);
      if (!OK_STATUSES.has(r.status)) {
        idx += req.count - n - 1;
        break; // 같은 요청의 추가 면은 시도하지 않음
      }
    }
  }
  return results;
}

function printSummary(results, ctx) {
  const lines = results.map((r) => {
    const c = r.cand ? `${r.cand.court}번 코트 ${r.cand.label}` : '-';
    const extra = r.rentNo ? `접수번호 ${r.rentNo}` : r.message || '';
    return `  ${r.status.padEnd(8)} | ${describeRequest(r.req).padEnd(28)} | ${c.padEnd(26)} | ${extra}`;
  });
  console.log('\n────────── 결과 요약 ──────────');
  console.log(lines.join('\n'));
  console.log('───────────────────────────────');
  const ok = results.filter((r) => r.status === 'success');
  if (ok.length) {
    console.log(`\x1b[33m※ 성공 ${ok.length}건. ${ctx.payNotice || '접수 후 48시간 이내 입금하지 않으면 자동 취소됩니다.'}`);
    console.log('※ 미납 시 이용이 제한될 수 있습니다. 쓰지 않을 예약은 마이페이지에서 직접 취소하세요.\x1b[0m');
  }
  const file = path.join(ctx.log.dir, `result-${ctx.log.stamp}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify(
      results.map((r) => ({
        request: describeRequest(r.req),
        status: r.status,
        court: r.cand?.court,
        date: r.cand?.date,
        time: r.cand?.label,
        rentNo: r.rentNo,
        state: r.state,
        message: r.message,
      })),
      null,
      2,
    ),
  );
  ctx.log.info(`결과 저장: ${path.relative(ROOT, file)}`);
}

async function runCheck(ctx) {
  const { api, log } = ctx;
  log.step('[점검] 코트 코드표 확인');
  const places = await api.places();
  const bad = places.filter((p) => !/^\d+번 코트$/.test(p.place_nm || '') || placeToCourt(p.place_cd) !== parseInt(p.place_nm, 10));
  log.info(`코트 ${places.length}개, 코드표 ${bad.length ? '불일치: ' + JSON.stringify(bad) : '일치'}`);

  await login(ctx);
  ctx.memNo = await getMemNo(ctx.page);
  log.info(`회원번호 확인: ${ctx.memNo ? '정상' : '실패'}`);
  const list = await api.rentList(ctx.memNo);
  log.info(`내 예약 목록: ${list.length}건 (${list.map((v) => `${v.rent_date} ${v.place_nm} ${v.state_nm}`).join(', ') || '없음'})`);
  log.info(`결제 안내: ${await api.payNotice()}`);

  log.step('[점검] 지금 시점의 후보 (예약 가능 여부는 오픈 후 달라질 수 있음)');
  for (const req of ctx.requests) {
    const st = (await api.monthState(req.date, '25')).find((x) => x.date === req.date);
    const tables = await fetchTables(api, req.date, req.courts, log);
    const cands = findCandidates(req, tables, new Set());
    log.info(
      `${describeRequest(req)} → 달력: ${st ? st.state_nm : '?'}, 후보 ${cands.length}개` +
        (cands.length ? ` (첫 후보: ${cands[0].court}번 ${cands[0].label})` : ''),
    );
    if (!cands.length) {
      const any = [...tables.values()].find((t) => t.length);
      if (any) log.info(`   그날 회차: ${any.map((s) => `${s.time_nm} ${s.start}`).join(', ')}`);
    }
  }
  log.ok('[점검] 완료');
}

async function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`설정 오류: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  if (cfg.args.help) {
    console.log(HELP);
    return;
  }
  const { args, settings, account, requests } = cfg;
  const log = createLogger(path.join(ROOT, 'logs'));
  const term = createTerminal();

  log.info(`모드: ${args.check ? '점검' : settings.dryRun ? '시험(제출 안 함)' : '실제 제출'}${args.observe ? ' + 관찰' : ''}`);
  requests.forEach((r) => log.info(`요청 #${r.id}: ${describeRequest(r)}`));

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

  const ctx = {
    page, context, api, hook, term, log, dialogs, settings, account, requests,
    dryRun: settings.dryRun, observe: args.observe, taken: new Set(), memNo: '', payNotice: '',
  };

  let exitCode = 0;
  try {
    if (args.check) {
      await runCheck(ctx);
    } else {
      const { offset } = await measureServerOffset(api, log);
      const openAt = args.now ? serverNow(offset) : computeOpenAt(settings.openAt, serverNow(offset));
      if (!args.now) {
        log.info(`예약 오픈 시각: ${fmtKST(openAt)} (KST), 대상 월: ${openedMonth(openAt)}`);
        const month = openedMonth(openAt);
        const off = requests.filter((r) => !r.date.startsWith(month));
        if (off.length) log.warn(`오픈 대상 월(${month})이 아닌 요청이 있습니다: ${off.map(describeRequest).join(' / ')}`);
      }

      // 사전 로그인 시각까지 대기
      const loginAt = openAt - settings.preLoginMinutes * 60000;
      if (serverNow(offset) < loginAt) {
        await sleepUntil(loginAt, offset, { log, label: '사전 로그인까지' });
        process.stdout.write('\n');
      }
      await login(ctx);
      ctx.memNo = await getMemNo(page);
      if (!ctx.memNo) log.warn('회원번호를 확인하지 못했습니다. 예약 목록 확인이 동작하지 않을 수 있습니다.');
      ctx.payNotice = await api.payNotice().catch(() => '');

      // 오픈 1분 전까지 세션 유지
      const waitPage = timePageUrl(requests[0].date, '25');
      while (serverNow(offset) < openAt - 60000) {
        const next = Math.min(openAt - 60000, serverNow(offset) + settings.keepAliveSeconds * 1000);
        await sleepUntil(next, offset, { log, label: '오픈까지' });
        if (serverNow(offset) >= openAt - 60000) break;
        await page.goto(waitPage, { waitUntil: 'domcontentloaded' }).catch(() => {});
        if (!(await api.checkLogin().catch(() => false))) {
          process.stdout.write('\n');
          log.warn('세션이 만료되어 다시 로그인합니다.');
          await login(ctx);
        }
      }
      if (serverNow(offset) < openAt) {
        if (!(await api.checkLogin().catch(() => false))) {
          process.stdout.write('\n');
          await login(ctx);
        }
        await sleepUntil(openAt, offset, { log, label: '오픈까지' });
        process.stdout.write('\n');
      }

      if (!args.now) {
        const opened = await waitForOpen(api, requests[0].date, { log, maxSeconds: settings.openPollSeconds });
        if (!opened) log.warn('오픈을 확인하지 못했지만 예약을 시도합니다.');
      }

      log.step('예약 시작');
      const results = await runAll(ctx);
      printSummary(results, ctx);
      if (results.some((r) => r.status !== 'success' && r.status !== 'dry-run')) exitCode = 1;
    }
  } catch (e) {
    log.error(`중단: ${e.stack || e.message}`);
    exitCode = 1;
  }

  await term.ask('\n브라우저를 닫으려면 Enter');
  term.close();
  await context.close().catch(() => {});
  process.exit(exitCode);
}

main();
