// 한 건 예약: 시간 선택 화면 → 체크 → 캡차① → 대관신청 → 신청서 입력 → 캡차② → 제출 → 확인
import path from 'node:path';
import { timePageUrl, findReservation } from './site.js';
import { waitForCaptcha, clearBanner, reloadCaptcha } from './captcha.js';
import { sanitize } from './logger.js';
import { sleep } from './time.js';

/** 사이트 alert/confirm 메시지 분류 */
export function classifyMessage(msg = '') {
  if (/입력문자가 맞습니다/.test(msg)) return 'info'; // 사이트 [확인] 버튼의 정답 안내
  if (/로그인/.test(msg)) return 'login';
  if (/자동입력|입력문자|방지 문|보안문자/.test(msg)) return 'captcha';
  if (/연속된 시간/.test(msg)) return 'consecutive';
  if (/선택하신 신청시간이 없습니다/.test(msg)) return 'noselection';
  if (/초과|한도|횟수|제한|이미.*신청/.test(msg)) return 'limit';
  if (/입력하세요|선택하세요|동의하세요/.test(msg)) return 'validation';
  return 'rejected';
}

/** URL 조건 또는 새 알림창이 나올 때까지 대기 */
async function waitOutcome(page, dialogs, { urlRe, timeoutMs, since }) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (dialogs.length > since) return { type: 'dialog', message: dialogs[dialogs.length - 1].message };
    if (urlRe.test(page.url())) return { type: 'url' };
    await sleep(60);
  }
  return { type: 'timeout' };
}

async function shot(page, ctx, name, maskSelectors = []) {
  try {
    const file = path.join(ctx.log.dir, `${ctx.log.stamp}-${name}.png`);
    await page.screenshot({
      path: file,
      fullPage: true,
      mask: maskSelectors.map((s) => page.locator(s)),
    });
    return file;
  } catch {
    return undefined;
  }
}

const FORM_MASK = ['#mem_nm', '#mobile_tel', '#team_nm', 'table:has-text("회원 생년월일")', 'text=/신청인\\s*:/'];
const RESULT_MASK = ['article table'];

async function verifyByList(ctx, cand) {
  try {
    const list = await ctx.api.rentList(ctx.memNo);
    return findReservation(list, cand);
  } catch (e) {
    ctx.log.warn(`예약 목록 확인 실패: ${e.message}`);
    return undefined;
  }
}

/** 사람에게 넘기고 기다린 뒤 예약 목록으로 결과를 판정 */
async function holdForHuman(ctx, cand, reason) {
  ctx.log.warn(`예상하지 못한 상황: ${reason}`);
  ctx.log.warn(ctx.ui ? '브라우저를 그대로 두었습니다. 직접 확인/마무리한 뒤 대시보드에서 [계속]을 누르세요.' : '브라우저를 그대로 두었습니다. 직접 확인/마무리한 뒤 터미널에서 Enter를 누르세요.');
  process.stdout.write('\x07');
  await ctx.term.nextLine(reason);
  const found = await verifyByList(ctx, cand);
  if (found) return { status: 'success', rentNo: found.rent_no, state: found.state_nm, message: '사람이 마무리 (예약 목록에서 확인)' };
  return { status: 'unknown', message: reason };
}

/**
 * 시간 체크박스 선택.
 * 사이트가 시간표를 그린 직후 한 번 더 다시 그리는 경우가 있어(로그인 상태),
 * 표가 안정될 때까지 기다리고, 클릭 후 실제로 체크됐는지 확인하며 재시도한다.
 */
async function selectSlots(page, timeNos, dialogs) {
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  const since = dialogs.length;
  const loc = (tn) => page.locator(`input[name="time"][value^="${tn};"]`);
  let lastErr = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    for (const tn of timeNos) {
      const cb = loc(tn);
      if ((await cb.count()) === 0) {
        if (attempt < 3) break; // 표가 다시 그려지는 중일 수 있음
        return { status: 'taken', message: `회차 ${tn} 선택 불가 (이미 예약됨)` };
      }
      if (await cb.isDisabled().catch(() => false)) return { status: 'taken', message: `회차 ${tn} 선택 불가 (이미 예약됨)` };
      if (!(await cb.isChecked().catch(() => false))) {
        await cb.click({ timeout: 3000 }).catch((e) => {
          lastErr = String(e.message || e).split('\n').find((l) => /intercepts|not visible|not stable|outside|Timeout/.test(l)) || String(e.message || e).split('\n')[0];
        });
      }
    }
    await sleep(200);
    if (dialogs.length > since) return { status: 'rejected', message: dialogs[dialogs.length - 1].message };
    const states = await Promise.all(timeNos.map((tn) => loc(tn).isChecked().catch(() => false)));
    if (states.every(Boolean)) return { status: 'ok' };
    await sleep(300);
  }
  // 원인 파악용: 체크박스 위에 무엇이 덮여 있는지
  const cover = await loc(timeNos[0])
    .evaluate((el) => {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!top || top === el) return `덮인 것 없음 (checked=${el.checked})`;
      const desc = (n) => `${n.tagName.toLowerCase()}${n.id ? '#' + n.id : ''}${n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\s+/).join('.') : ''}`;
      const chain = [];
      for (let n = top; n && n !== document.body && chain.length < 4; n = n.parentElement) chain.push(desc(n));
      return `덮은 요소: ${chain.join(' < ')}`;
    })
    .catch((e) => `확인 실패: ${String(e.message).split('\n')[0]}`);
  return { status: 'error', message: `시간 체크박스를 선택하지 못했습니다 (${lastErr || '클릭 오류 없음'}; ${cover})` };
}

async function fillApplication(page, app) {
  const f = page.locator('form#writeForm');
  await f.waitFor({ timeout: 15000 });

  const memNm = f.locator('#mem_nm');
  let memName = await memNm.inputValue();
  if (!memName && app.memberName) {
    await memNm.fill(app.memberName);
    memName = app.memberName;
  }
  const teamName = app.teamName || memName;
  if (!teamName) throw new Error('신청자명/대표자명이 비어 있습니다 (settings.application.teamName 설정)');
  await f.locator('#team_nm').fill(teamName);
  await f.locator(app.teamYn === 'Y' ? '#team_yn1' : '#team_yn2').check();
  await f.locator('#users').fill(String(app.users));

  const mobile = f.locator('#mobile_tel');
  if (!(await mobile.inputValue()) && app.mobileTel) await mobile.fill(app.mobileTel);
  if (!(await mobile.inputValue())) throw new Error('휴대전화번호가 비어 있습니다 (settings.application.mobileTel 설정)');
  if (app.tel) await f.locator('#tel').fill(app.tel);
  if (app.title) await f.locator('#title').fill(app.title);
  await f.locator('#purpose').fill(app.purpose);

  for (const sel of ['input[name="agree_use"]', 'input[name="agree_private"]']) {
    const cb = f.locator(sel).first();
    if (!(await cb.isChecked())) await cb.check();
  }
  return { memName };
}

async function verifyForm(page, cand) {
  const v = await page.evaluate(() => {
    const g = (n) => document.querySelector(`#writeForm [name="${n}"]`)?.value || '';
    return { start_date: g('start_date'), time_datas: g('time_datas'), place_code: g('place_code') };
  });
  const tns = v.time_datas.split('|').map((s) => s.split(';')[0]).filter(Boolean);
  const ok =
    v.start_date.replaceAll('-', '') === cand.date.replaceAll('-', '') &&
    String(v.place_code) === String(cand.place) &&
    tns.length === cand.timeNos.length &&
    cand.timeNos.every((t) => tns.includes(t));
  return { ok, v };
}

/**
 * @returns {Promise<{status:'success'|'dry-run'|'taken'|'rejected'|'limit'|'timeout'|'relogin'|'unknown'|'error', message?:string, rentNo?:string}>}
 */
export async function reserveOne(ctx, cand, label) {
  const { page, dialogs, settings, log } = ctx;
  const timeoutMs = settings.captchaTimeoutSeconds * 1000;
  const maxTries = settings.maxRetriesPerItem + 1;
  let secrets = [];

  // ── 1단계: 시간 선택 화면 → 캡차① → 신청서 화면 ──
  let reachedForm = false;
  for (let attempt = 1; attempt <= maxTries && !reachedForm; attempt++) {
    await page.goto(timePageUrl(cand.date, cand.place), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => document.querySelector('.regist_list table tbody tr'),
      null,
      { timeout: 15000 },
    );
    const logged = await page.evaluate(() => typeof window.MEM_NO !== 'undefined' && !!window.MEM_NO);
    if (!logged) return { status: 'relogin', message: '로그인이 풀렸습니다' };

    ctx.step?.('check');
    const sel = await selectSlots(page, cand.timeNos, dialogs);
    if (sel.status !== 'ok') return sel;

    if (attempt > 1) await reloadCaptcha(page);
    ctx.step?.('captcha1');
    const c = await waitForCaptcha({ page, hook: ctx.hook, term: ctx.term, label: `${label} [캡차①]`, timeoutMs, log, ui: ctx.ui, signal: ctx.signal });
    if (!c.ok) return c.reason === 'stopped' ? { status: 'stopped', message: '중지됨' } : { status: 'timeout', message: '캡차① 입력 시간 초과' };

    const since = c.source === 'navigated' ? dialogs.length - 1 : dialogs.length;
    if (c.source !== 'navigated') await page.locator('button.action_application').first().click();
    else log.info('사람이 직접 [대관신청]을 눌렀습니다. 버튼 클릭을 건너뜁니다.');
    const o = await waitOutcome(page, dialogs, { urlRe: /action=write/, timeoutMs: 15000, since: Math.max(0, since) });
    if (o.type === 'url') {
      try {
        await page.locator('form#writeForm').waitFor({ timeout: 10000 });
        reachedForm = true;
      } catch {
        if (dialogs.length > since) {
          const msg = dialogs[dialogs.length - 1].message;
          if (classifyMessage(msg) === 'captcha') { log.warn(`캡차① 오류: ${msg} → 다시 입력`); continue; }
          return { status: classifyMessage(msg) === 'limit' ? 'limit' : 'rejected', message: msg };
        }
        return holdForHuman(ctx, cand, '신청서 화면이 열리지 않음');
      }
    } else if (o.type === 'dialog') {
      const kind = classifyMessage(o.message);
      if (kind === 'captcha') { log.warn(`캡차① 오류: ${o.message} → 다시 입력`); continue; }
      if (kind === 'login') return { status: 'relogin', message: o.message };
      if (kind === 'limit') return { status: 'limit', message: o.message };
      return { status: 'rejected', message: o.message };
    } else {
      return holdForHuman(ctx, cand, '대관신청 후 응답 없음');
    }
  }
  if (!reachedForm) return { status: 'rejected', message: '캡차① 재시도 횟수 초과' };

  // ── 2단계: 신청서 자동 입력 ──
  ctx.step?.('form');
  const { memName } = await fillApplication(page, settings.application);
  secrets = [memName, settings.application.teamName].filter(Boolean);
  const vf = await verifyForm(page, cand);
  if (!vf.ok) {
    log.error(`신청서 내용이 요청과 다릅니다: ${JSON.stringify(vf.v)}`);
    return holdForHuman(ctx, cand, '신청서 내용 불일치');
  }
  log.info('신청서 자동 입력 완료');

  if (ctx.dryRun) {
    const f = await shot(page, ctx, `dryrun-${cand.date}-c${cand.court}`, FORM_MASK);
    log.ok(`[시험 모드] 제출 직전에서 멈춤${f ? ` (스크린샷: ${path.relative(process.cwd(), f)})` : ''}`);
    await clearBanner(page);
    return { status: 'dry-run', message: '제출 안 함' };
  }

  // ── 3단계: 캡차② → 제출 ──
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    if (attempt > 1) await reloadCaptcha(page);
    ctx.step?.('captcha2');
    const c = await waitForCaptcha({ page, hook: ctx.hook, term: ctx.term, label: `${label} [캡차② — Enter 시 제출]`, timeoutMs, log, ui: ctx.ui, signal: ctx.signal });
    if (!c.ok) return c.reason === 'stopped' ? { status: 'stopped', message: '중지됨' } : { status: 'timeout', message: '캡차② 입력 시간 초과' };

    const since = c.source === 'navigated' ? Math.max(0, dialogs.length - 1) : dialogs.length;
    if (c.source !== 'navigated') await page.locator('form#writeForm button[type="submit"]').first().click();
    else log.info('사람이 직접 [시설예약신청]을 눌렀습니다. 버튼 클릭을 건너뜁니다.');
    const o = await waitOutcome(page, dialogs, { urlRe: /action=reg_read/, timeoutMs: 20000, since });

    if (o.type === 'url') {
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      const rentNo = new URL(page.url()).searchParams.get('rent_no') || '';
      const state = await page
        .evaluate(() => {
          const th = [...document.querySelectorAll('article th')].find((e) => e.innerText.trim() === '대관상태');
          return th?.nextElementSibling?.innerText.trim() || '';
        })
        .catch(() => '');
      await shot(page, ctx, `success-${cand.date}-c${cand.court}`, RESULT_MASK);
      const found = await verifyByList(ctx, cand);
      return {
        status: 'success',
        rentNo: rentNo || found?.rent_no,
        state: state || found?.state_nm,
        message: found ? '예약 목록에서 확인됨' : '완료 화면 확인 (예약 목록 확인 실패)',
      };
    }

    // 알림창이 떴거나 응답이 없다
    const onForm = (await page.locator('form#writeForm').count()) > 0;
    if (o.type === 'dialog') {
      const kind = classifyMessage(o.message);
      log.warn(`제출 후 사이트 알림: ${o.message}`);
      if (kind === 'captcha' && onForm) continue;
      if (kind === 'captcha' && !onForm) {
        // 서버가 캡차 오류로 다른 화면을 보여준 경우: 처음부터 다시 (재귀 한 번)
        return { status: 'rejected', message: `캡차② 오류 후 신청서 화면 이탈: ${o.message}` };
      }
      if (kind === 'validation' && onForm) {
        return holdForHuman(ctx, cand, `신청서 검증 오류: ${o.message}`);
      }
      const found = await verifyByList(ctx, cand);
      if (found) return { status: 'success', rentNo: found.rent_no, state: found.state_nm, message: `알림 "${o.message}" 후 예약 목록에서 확인` };
      return { status: kind === 'limit' ? 'limit' : 'rejected', message: o.message };
    }

    // timeout
    const found = await verifyByList(ctx, cand);
    if (found) return { status: 'success', rentNo: found.rent_no, state: found.state_nm, message: '응답 지연, 예약 목록에서 확인' };
    const text = await page.locator('article').innerText().catch(() => '');
    log.warn(`제출 후 화면(일부): ${sanitize(text, secrets).slice(0, 300)}`);
    await shot(page, ctx, `unknown-${cand.date}-c${cand.court}`, [...FORM_MASK, ...RESULT_MASK]);
    return holdForHuman(ctx, cand, '제출 후 결과 화면을 판단할 수 없음');
  }
  return { status: 'rejected', message: '캡차② 재시도 횟수 초과' };
}
