// 로그인, 회원번호 확인
import { BASE, LOGIN_URL, CENTER, PART, RENT_TYPE } from './site.js';
import { sleep } from './time.js';

export async function login({ page, api, account, dialogs, log }) {
  if (await api.checkLogin().catch(() => false)) {
    log.info('이미 로그인되어 있습니다.');
    return;
  }
  log.step('로그인 중...');
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
  const form = page.locator('form#memberLoginForm');
  if ((await form.count()) === 0) {
    // 로그인 폼이 없으면 이미 로그인된 상태일 수 있다
    if (await api.checkLogin()) return;
    throw new Error('로그인 폼을 찾지 못했습니다 (사이트 구조 변경?)');
  }
  await page.fill('#user_id', account.userId);
  await page.fill('#user_password', account.password);
  const before = dialogs.length;
  await form.locator('button[type="submit"]').click();

  const end = Date.now() + 15000;
  while (Date.now() < end) {
    await sleep(500);
    if (dialogs.length > before) {
      const msg = dialogs[dialogs.length - 1].message;
      throw new Error(`로그인 실패: ${msg}`);
    }
    if (!page.url().includes('/fmcs/18') && (await api.checkLogin().catch(() => false))) {
      log.ok('로그인 성공');
      return;
    }
  }
  if (await api.checkLogin().catch(() => false)) {
    log.ok('로그인 성공');
    return;
  }
  throw new Error('로그인 확인 실패 (아이디/비밀번호 또는 추가 인증 화면을 확인하세요)');
}

/** 대관 페이지의 전역 MEM_NO (내 예약 목록 조회에 필요) */
export async function getMemNo(page) {
  const url = `${BASE}/fmcs/3?facilities_type=C&rent_type=${RENT_TYPE}&center=${CENTER}&part=${PART}&place=25`;
  if (!page.url().startsWith(`${BASE}/fmcs/3`)) await page.goto(url, { waitUntil: 'domcontentloaded' });
  const memNo = await page.evaluate(() => (typeof window.MEM_NO !== 'undefined' ? window.MEM_NO : ''));
  return memNo ? String(memNo) : '';
}
