// 아이폰 안내문(mobile/README.md)에 넣을 예시 화면을 찍는다.  실행: npm run mobile:images
// 로그인하지 않고, 로그인 확인·예약 목록·신청서·제출은 모두 가짜로 응답한다. 실제 예약은 생기지 않고 개인정보도 나오지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { FORM } from './mock-form.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'mobile', 'images');
const SITE = 'https://gjcenter.gjcs.or.kr/fmcs/3?facilities_type=T';
// 예시로 쓸 날짜(다음에 열리는 달). 달이 지나면 함께 바꾼다.
const OPEN = Date.UTC(2027, 0, 18, 0); // 1/18 09:00 KST
const DATES = ['2027-02-13', '2027-02-20'];

fs.mkdirSync(OUT, { recursive: true });
const code = fs.readFileSync(path.join(ROOT, 'mobile', 'yangbeol-helper.user.js'), 'utf8');
const { defaultBrowserType, ...iphone } = devices['iPhone 14'];
const browser = await chromium.launch({ channel: 'chrome' });
const json = (r, v) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(v) });

const ctx = await browser.newContext({ ...iphone, viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
const lead = 8 * 60e3 + 12e3; // 08:51:48에 대기를 누른 모습
await ctx.addInitScript(`{let D=${OPEN - lead - Date.now()};const o=Date.now.bind(Date);Date.now=()=>o()+D+Number(sessionStorage.getItem('shot_jump')||0)}`);
await ctx.addInitScript(`document.addEventListener('DOMContentLoaded',()=>{${code}\n})`);
await ctx.route('**/*', (r) => (r.request().method() === 'POST' ? r.abort() : r.fallback()));
await ctx.route(/check_login\.jsp/, (r) => json(r, { ISLOGIN: true, LOGIN_URL: '/fmcs/18' }));
const rents = [];
await ctx.route(/rent_list/, (r) => json(r, { result_values: rents }));
await ctx.route(/rent_reservation_check/, (r) => json(r, { error: false }));
await ctx.route(/place_month_state_list/, async (r) => {
  const res = await r.fetch();
  const rows = JSON.parse((await res.text()).trim());
  await json(r, opened ? rows.map((x) => (x.state_nm === '예약불가' ? { ...x, state_cd: '10', state_nm: '예약가능' } : x)) : rows);
});
await ctx.route(/action=write/, (r) => {
  const q = new URL(r.request().url()).searchParams;
  if (r.request().method() === 'GET') return r.fulfill({ contentType: 'text/html;charset=utf-8', body: FORM(q) });
  const d = new URLSearchParams(r.request().postData() || '');
  const [, , st] = d.get('time_datas').split(';');
  rents.push({ rent_no: `예시-${rents.length + 1}`, state_cd: '10', rent_date: d.get('start_date').replace(/(....)(..)(..)/, '$1-$2-$3'), place_cd: d.get('place_code'), rent_time: `${st.slice(0, 2)}:${st.slice(2)}` });
  return r.fulfill({ contentType: 'text/html;charset=utf-8', body: '<!doctype html><meta name="viewport" content="width=device-width"><script>var MEM_NO="0"</script><h2 style="margin:40px 16px">시설대관 예약 신청완료</h2>' });
});

let opened = false;
const p = await ctx.newPage();
p.setDefaultTimeout(15000);
p.on('dialog', (d) => d.accept().catch(() => {}));
const h = (q) => p.locator(`#yb-helper ${q}`);
const shot = async (name) => {
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log('저장:', name);
};
try {
  await p.goto(SITE, { waitUntil: 'domcontentloaded' });
  await h('#date').waitFor();
  for (const [i, d] of DATES.entries()) {
    await h('#date').fill(d);
    await h('[data-slot]').first().waitFor();
    await h('[data-slot]').nth(1).click();
    if (!i) await shot('1-date');
    await h('#add').click();
    await p.waitForTimeout(200);
  }
  for (const c of [5, 6, 7]) await h(`[data-court="${c}"]`).click();
  await h('.panel').evaluate((el) => (el.scrollTop = 300));
  await shot('2-court');
  await h('.panel').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot('3-list');
  await p.goto(SITE, { waitUntil: 'domcontentloaded' }); // 새로 들어온 모습
  await h('#keep').waitFor();
  await shot('0-ask');
  await h('#keep').click();
  await h('#real-wait').click();
  await h('.big').waitFor();
  await shot('4-wait');
  opened = true;
  await p.evaluate((at) => sessionStorage.setItem('shot_jump', at - Date.now() - 500), OPEN); // 오픈 0.5초 전으로 건너뛴다
  for (let i = 0; i < DATES.length; i++) {
    await p.locator('#yb-next').waitFor();
    if (!i) await shot('5-captcha1');
    await p.fill('#captcha', '000000');
    await p.locator('#yb-next').click();
    await p.locator('#yb-submit').waitFor();
    await p.waitForLoadState('load');
    if (!i) await shot('6-captcha2');
    await p.fill('#writeForm [name=captcha]', '000000');
    await p.locator('#yb-submit').click();
  }
  await h('#back').waitFor();
  await shot('7-done');
} catch (e) {
  console.error('실패:', e.message.split('\n')[0], '| 화면:', await h('#ui').innerText().catch(() => ''));
  process.exitCode = 1;
} finally {
  await browser.close();
}
