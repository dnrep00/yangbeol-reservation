#!/usr/bin/env node
// 사용자 매뉴얼(docs/MANUAL.md)용 화면 캡처.
//   npm run manual:images
//
// 실제 서버·예약 사이트에 접속하지 않는다. 대시보드 파일(public/)을 그대로 띄우고,
// 서버 응답과 진행 상태는 전부 아래의 "가짜 데이터"로 채운다.
// 그래서 이름·전화번호·실제 캡차 같은 개인정보가 이미지에 들어가지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'docs', 'images');
const BASE = 'http://127.0.0.1:8787';
fs.mkdirSync(OUT, { recursive: true });

// ── 시각 (KST → ms) ──
const kst = (s) => Date.parse(`${s}+09:00`);
const OPEN_AT = kst('2027-01-18T09:00:00');

// ── 가짜 데이터 ──
// 장면 시각에 맞는 예약 시기 (오픈이 지나면 다음 달 오픈 기준)
function windowAt(now) {
  const today = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  return now < OPEN_AT
    ? { now, today, nextOpenAt: OPEN_AT, targetMonth: '2027-02', openMonth: '2027-01', offset: 0 }
    : { now, today, nextOpenAt: kst('2027-02-18T09:00:00'), targetMonth: '2027-03', openMonth: '2027-02', offset: 0 };
}

const WEEKEND = [
  ['1부(주말)', '07:00', '09:00', 66000],
  ['2부(주말)', '09:00', '11:00', 66000],
  ['3부(주말)', '12:00', '14:00', 66000],
  ['4부(주말)', '14:00', '16:00', 66000],
  ['5부(주말)', '16:00', '18:00', 66000],
  ['6부(주말)', '18:00', '20:00', 77000],
];
const WEEKDAY = [
  ['1부', '06:00', '08:00', 55000],
  ['2부', '08:00', '10:00', 55000],
  ['3부', '11:00', '13:00', 55000],
  ['4부', '13:00', '15:00', 55000],
  ['5부', '15:00', '17:00', 55000],
  ['6부', '18:00', '20:00', 66000],
  ['7부', '20:00', '22:00', 66000],
];
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const slotsOf = (date) =>
  (dow(date) === 0 || dow(date) === 6 ? WEEKEND : WEEKDAY).map(([name, start, end, amount]) => ({ name, start, end, amount }));

function monthOf(ym) {
  const [y, m] = ym.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const rows = [];
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${String(d).padStart(2, '0')}`;
    const holiday = dow(date) === 1 || (ym === '2027-02' && d >= 6 && d <= 8); // 월요일, 설 연휴
    rows.push({ date, state: holiday ? '휴관일' : '예약가능' });
  }
  return rows;
}

const CONFIG = {
  requests: [
    { date: '2027-02-13', start: '09:00', courts: 'any', count: 1 },
    { date: '2027-02-20', start: '09:00', courts: 'any', count: 1 },
    { date: '2027-02-27', start: ['07:00', '09:00'], courts: [3, 4], courtsFallback: true, count: 1 },
  ],
  defaultCourts: { order: [5, 6, 7, 8], fallback: true },
  application: { teamName: '', teamYn: 'N', users: 4, purpose: '테니스 운동' },
  hasAccount: true,
};

const PLAN = [
  { idx: 1, n: 0, date: '2027-02-13', slots: ['09:00'] },
  { idx: 2, n: 0, date: '2027-02-20', slots: ['09:00'] },
  { idx: 3, n: 0, date: '2027-02-27', slots: ['07:00', '09:00'] },
];

const log = (at, level, msg) => ({ level, msg, at: kst(at) });

// 예시 캡차 그림 (사이트 캡차가 아님: 숫자를 그린 SVG)
const CAPTCHA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="50" viewBox="0 0 150 50">
<rect width="150" height="50" fill="#f4f4f4"/>
<path d="M5 30 Q40 10 75 28 T145 22" stroke="#999" stroke-width="2" fill="none"/>
<text x="16" y="36" font-family="Georgia,serif" font-size="30" font-style="italic" fill="#333" letter-spacing="4">482915</text>
<path d="M10 18 L140 38" stroke="#555" stroke-width="1.5"/>
</svg>`;
const CAPTCHA_IMG = `data:image/svg+xml;base64,${Buffer.from(CAPTCHA_SVG).toString('base64')}`;

const SCENES = {
  setup: { now: kst('2026-12-19T10:00:00'), eng: idleEngine() },
  waiting: {
    now: kst('2027-01-17T22:14:05'),
    eng: {
      ...idleEngine(),
      status: 'waiting',
      phase: 'before-login',
      mode: 'wait',
      dryRun: false,
      openAt: OPEN_AT,
      loginAt: OPEN_AT - 10 * 60e3,
      plan: PLAN,
      running: true,
      logs: [
        log('2027-01-17T22:13:58', 'step', '예약 대기 시작 · 실제 제출 · 3건'),
        log('2027-01-17T22:13:58', 'info', '요청 #1: 2027-02-13 09:00 아무 코트'),
        log('2027-01-17T22:13:58', 'info', '요청 #2: 2027-02-20 09:00 아무 코트'),
        log('2027-01-17T22:13:58', 'info', '요청 #3: 2027-02-27 07:00+09:00 3,4번 → 나머지'),
        log('2027-01-17T22:13:59', 'info', '서버 시각 동기화: 차이 2310ms (오차 ±35ms)'),
        log('2027-01-17T22:13:59', 'info', '오픈 2027-01-18 09:00:00 · 사전 로그인 2027-01-18 08:50:00 (KST)'),
      ],
    },
  },
  captcha: {
    now: kst('2027-01-18T09:00:21'),
    eng: {
      ...idleEngine(),
      status: 'running',
      phase: 'run',
      mode: 'wait',
      dryRun: false,
      openAt: OPEN_AT,
      plan: PLAN,
      running: true,
      items: {
        1: {
          idx: 1,
          state: 'done',
          result: { status: 'success', court: 5, time: '2부(주말) 09:00~11:00', rentNo: '81234', state: '심의중(신청)' },
        },
        2: { idx: 2, state: 'run', step: 'captcha1', court: 5, label: '[2/3] 2027-02-20 2부(주말) 09:00~11:00 5번 코트' },
      },
      captcha: { at: kst('2027-01-18T09:00:19'), label: '[2/3] 2027-02-20 2부(주말) 09:00~11:00 5번 코트 [캡차①]', image: CAPTCHA_IMG },
      logs: [
        log('2027-01-18T08:50:00', 'step', '로그인 중...'),
        log('2027-01-18T08:50:02', 'ok', '로그인 성공'),
        log('2027-01-18T09:00:00', 'ok', '예약 오픈 확인 (2027-02-13: 예약가능, 조회 1회)'),
        log('2027-01-18T09:00:00', 'step', '[1/3] 2027-02-13 2부(주말) 09:00~11:00 5번 코트 예약 시도 (남은 후보 11개)'),
        log('2027-01-18T09:00:02', 'step', '[1/3] 2027-02-13 2부(주말) 09:00~11:00 5번 코트 [캡차①] → 대시보드(또는 브라우저)에서 캡차를 입력하고 Enter'),
        log('2027-01-18T09:00:09', 'info', '신청서 자동 입력 완료'),
        log('2027-01-18T09:00:11', 'step', '[1/3] 2027-02-13 2부(주말) 09:00~11:00 5번 코트 [캡차② — Enter 시 제출] → 대시보드(또는 브라우저)에서 캡차를 입력하고 Enter'),
        log('2027-01-18T09:00:16', 'ok', '[1/3] 2027-02-13 2부(주말) 09:00~11:00 5번 코트 예약 성공! 접수번호 81234 (심의중(신청))'),
        log('2027-01-18T09:00:17', 'step', '[2/3] 2027-02-20 2부(주말) 09:00~11:00 5번 코트 예약 시도 (남은 후보 10개)'),
        log('2027-01-18T09:00:19', 'step', '[2/3] 2027-02-20 2부(주말) 09:00~11:00 5번 코트 [캡차①] → 대시보드(또는 브라우저)에서 캡차를 입력하고 Enter'),
      ],
    },
  },
  done: {
    now: kst('2027-01-18T09:01:10'),
    eng: {
      ...idleEngine(),
      status: 'done',
      mode: 'wait',
      dryRun: false,
      openAt: OPEN_AT,
      plan: PLAN,
      results: [
        result(1, '2027-02-13', 'success', 5, '2부(주말) 09:00~11:00', '81234'),
        result(2, '2027-02-20', 'success', 6, '2부(주말) 09:00~11:00', '81241'),
        { ...result(3, '2027-02-27', 'none'), request: '2027-02-27 07:00+09:00', message: '조건에 맞는 빈 코트 없음' },
      ],
      logs: [
        log('2027-01-18T09:00:24', 'warn', '[2/3] 2027-02-20 2부(주말) 09:00~11:00 5번 코트 실패: taken 회차 1031 선택 불가 (이미 예약됨)'),
        log('2027-01-18T09:00:25', 'step', '[2/3] 2027-02-20 2부(주말) 09:00~11:00 6번 코트 예약 시도 (남은 후보 9개)'),
        log('2027-01-18T09:00:44', 'ok', '[2/3] 2027-02-20 2부(주말) 09:00~11:00 6번 코트 예약 성공! 접수번호 81241 (심의중(신청))'),
        log('2027-01-18T09:00:46', 'info', '결과 저장: logs\\result-20270118085958-1800233998000.json'),
        log('2027-01-18T09:00:46', 'ok', '끝: 성공 2 / 3'),
      ],
    },
  },
  dryrun: {
    now: kst('2026-12-19T10:20:00'),
    eng: {
      ...idleEngine(),
      status: 'done',
      mode: 'now',
      dryRun: true,
      plan: [{ idx: 1, n: 0, date: '2027-01-05', slots: ['06:00'] }],
      results: [{ ...result(1, '2027-01-05', 'dry-run', 1, '1부 06:00~08:00'), message: '제출 직전에서 멈춤' }],
      logs: [
        log('2026-12-19T10:19:40', 'step', '지금 예약 시작 · 시험(제출 안 함) · 1건'),
        log('2026-12-19T10:19:42', 'ok', '로그인 성공'),
        log('2026-12-19T10:19:42', 'step', '[1/1] 2027-01-05 1부 06:00~08:00 1번 코트 예약 시도 (남은 후보 11개)'),
        log('2026-12-19T10:19:44', 'step', '[1/1] 2027-01-05 1부 06:00~08:00 1번 코트 [캡차①] → 대시보드(또는 브라우저)에서 캡차를 입력하고 Enter'),
        log('2026-12-19T10:19:52', 'info', '신청서 자동 입력 완료'),
        log('2026-12-19T10:19:54', 'ok', '[시험 모드] 제출 직전에서 멈춤 (스크린샷: logs\\20261219101938-dryrun-2027-01-05-c1.png)'),
        log('2026-12-19T10:19:54', 'ok', '끝: 시험 완료 1 / 1 (제출 안 함)'),
      ],
    },
  },
};

function idleEngine() {
  return {
    status: 'idle', phase: '', mode: null, dryRun: null, openAt: null, loginAt: null, offset: 0,
    plan: [], items: {}, captcha: null, prompt: null, results: null, payNotice: '', error: '', running: false, logs: [],
  };
}
function result(idx, date, status, court, time, rentNo) {
  return { idx, reqId: idx, request: `${date} 09:00`, date, status, court, time, rentNo, state: status === 'success' ? '심의중(신청)' : undefined, message: '', at: kst('2027-01-18T09:00:30') };
}

// ── 브라우저 준비 ──
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));

async function openScene(name, { width = 1400, height = 900 } = {}) {
  const scene = SCENES[name];
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1.5, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(scene.now));
  // 서버 실시간 연결(EventSource)을 가짜로 바꿔 장면 상태를 넣는다
  await page.addInitScript((eng) => {
    window.EventSource = class {
      constructor() {
        this.h = {};
        setTimeout(() => (this.h.hello || []).forEach((f) => f({ data: JSON.stringify(eng) })), 0);
      }
      addEventListener(t, f) {
        (this.h[t] ||= []).push(f);
      }
      close() {}
    };
  }, scene.eng);
  await page.route(`${BASE}/**`, (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
    if (p === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(PUBLIC, 'index.html')) });
    if (p === '/app.js' || p === '/style.css')
      return route.fulfill({ status: 200, contentType: p.endsWith('.js') ? 'text/javascript' : 'text/css', body: fs.readFileSync(path.join(PUBLIC, p.slice(1))) });
    if (p === '/api/config') return json(CONFIG);
    if (p === '/api/window') return json(windowAt(scene.now));
    if (p === '/api/month') return json(monthOf(url.searchParams.get('ym')));
    if (p === '/api/slots') return json(slotsOf(url.searchParams.get('date')));
    if (p === '/favicon.ico') return route.fulfill({ status: 204, body: '' });
    return json({});
  });
  await page.goto(`${BASE}/?t=manual`);
  await page.waitForSelector('#app[data-view]');
  await page.waitForTimeout(600);
  return { page, context };
}

const shots = [];
async function shot(target, file, opts = {}) {
  const p = path.join(OUT, file);
  await target.screenshot({ path: p, animations: 'disabled', ...opts });
  shots.push(file);
}

// ① 설정 화면
{
  const { page, context } = await openScene('setup');
  await shot(page, '01-setup-overview.png', { fullPage: true });
  await shot(page.locator('.grid2 > section').nth(1), '03-default-courts.png');
  await page.click('[data-edit] >> nth=2');
  await page.waitForTimeout(200);
  await shot(page.locator('section.card.mt'), '04-list-court-override.png');
  await page.click('[data-edit] >> nth=2'); // 접기
  await page.click('#pick-sat');
  await page.waitForTimeout(300);
  await page.click('[data-chip="09:00"]');
  await page.waitForTimeout(200);
  await shot(page.locator('.grid2 > section').first(), '02-calendar.png');
  await context.close();
}
// ② 대기 화면
{
  const { page, context } = await openScene('waiting', { height: 760 });
  await shot(page, '06-waiting.png');
  await context.close();
}
// ③ 캡차 입력
{
  const { page, context } = await openScene('captcha', { height: 820 });
  await page.fill('#captcha-in', '4829');
  await shot(page, '07-captcha.png');
  await shot(page.locator('.captcha-card'), '08-captcha-card.png');
  await context.close();
}
// ④ 완료 화면
{
  const { page, context } = await openScene('done');
  await shot(page, '09-done.png', { fullPage: true });
  await context.close();
}
// ⑤ 시험 실행 결과
{
  const { page, context } = await openScene('dryrun', { height: 640 });
  await shot(page, '10-dryrun-done.png');
  await context.close();
}

// ⑥ 배치 파일 실행 창 (실제 출력 문구를 콘솔 모양으로 그림)
async function consoleShot(file, title, lines) {
  const context = await browser.newContext({ viewport: { width: 820, height: 200 }, deviceScaleFactor: 1.5 });
  const page = await context.newPage();
  const body = lines.map((l) => `<div class="${l.startsWith('~') ? 'g' : ''}">${(l.replace(/^~/, '') || '&nbsp;').replace(/</g, '&lt;')}</div>`).join('');
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#fff;font-family:'Malgun Gothic',sans-serif}
    .win{margin:12px;border:1px solid #999;box-shadow:0 2px 10px #0003;width:780px}
    .bar{background:#f0f0f0;padding:6px 10px;font-size:13px;border-bottom:1px solid #ccc}
    .con{background:#0c0c0c;color:#ccc;font:14px/1.45 Consolas,'D2Coding','Malgun Gothic',monospace;padding:10px 12px;white-space:pre}
    .g{color:#13a10e}</style><div class="win"><div class="bar">${title}</div><div class="con">${body}</div></div>`);
  await shot(page.locator('.win'), file);
  await context.close();
}
await consoleShot('11-setup-cmd.png', '양벌 예약 도우미 - 처음 설치', [
  '',
  '============================================',
  '  양벌 테니스 돔 예약 도우미 - 처음 설치',
  '============================================',
  '',
  '[1/3] Node.js v24.20.0 확인',
  '',
  '[2/3] 필요한 부품을 설치합니다. (1~2분 걸릴 수 있습니다)',
  '',
  'added 3 packages in 4s',
  '',
  '[3/3] 계정 파일을 만들었습니다. 곧 메모장이 열립니다.',
  '      "아이디", "비밀번호" 자리에 예약 사이트 아이디와 비밀번호를 넣고',
  '      저장(Ctrl+S)한 뒤 메모장을 닫으세요.',
  '',
  '============================================',
  '  설치가 끝났습니다.',
  '  이제 run.cmd 를 더블클릭하면 대시보드가 열립니다.',
  '  처음이면 대시보드에서 [시험 실행]으로 한 번 연습해 보세요.',
  '============================================',
  '',
  '계속하려면 아무 키나 누르십시오 . . .',
]);
await consoleShot('12-run-cmd.png', '양벌 예약 도우미 - 대시보드 (이 창을 닫으면 예약이 멈춥니다)', [
  '',
  '  대시보드를 켭니다. 잠시 뒤 브라우저가 열립니다.',
  '  이 창은 예약이 끝날 때까지 닫지 마세요. (최소화는 괜찮습니다)',
  '  끝내려면 이 창에서 Ctrl+C 를 누르거나 창을 닫으세요.',
  '',
  '~2026-12-19 10:00:01 [ok] 대시보드: http://127.0.0.1:8787/?t=0123456789abcdef0123456789abcdef',
  '',
  '이 창을 닫으면 대시보드와 예약이 멈춥니다. 끝내려면 Ctrl+C.',
  '',
  '2026-12-19 10:00:02 [info] 서버 시각 동기화: 차이 2310ms (오차 ±35ms)',
]);

await browser.close();
console.log(`캡처 ${shots.length}장 → docs/images/\n  ${shots.join('\n  ')}`);
