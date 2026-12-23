#!/usr/bin/env node
// 양벌 테니스 돔 예약 도우미 — 진입점
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ConfigError, ROOT } from './config.js';
import { createLogger } from './logger.js';
import { placeToCourt } from './site.js';
import { findCandidates, describeRequest } from './planner.js';
import { login, getMemNo } from './auth.js';
import { createTerminal } from './captcha.js';
import { measureServerOffset, sleepUntil, serverNow } from './scheduler.js';
import { computeOpenAt, openedMonth, fmtKST } from './time.js';
import { createBrowserSession, fetchTables, runAll, loginAndHold, resultRow, dropFinished, OK_STATUSES } from './flow.js';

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
  npm run ui                     대시보드 화면으로 설정·실행

캡차는 사람이 직접 입력합니다. 브라우저의 캡차 입력란에 입력하고 Enter.
`;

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
    console.log(`\x1b[33m※ 성공 ${ok.length}건. 관리자 심의(승인) 대기 상태입니다. 관리자가 승인한 뒤 48시간 안에 입금하지 않으면 자동 취소됩니다.`);
    console.log('※ 미납 시 이용이 제한될 수 있습니다. 쓰지 않을 예약은 마이페이지에서 직접 취소하세요.\x1b[0m');
  }
  const file = path.join(ctx.log.dir, `result-${ctx.log.stamp}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify(
      results.map((r) => resultRow(r, r.idx)),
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

  const { context, page, dialogs, hook, api } = await createBrowserSession({ settings, log });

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
      await loginAndHold(ctx, { openAt, offset, now: args.now });

      log.step('예약 시작');
      const results = await runAll(ctx);
      printSummary(results, ctx);
      if (!args.reqs.length) dropFinished(ctx, results);
      if (results.some((r) => !OK_STATUSES.has(r.status))) exitCode = 1;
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
