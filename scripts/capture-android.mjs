// 안드로이드 안내문(android/README.md)에 넣을 앱 화면을 찍는다.  실행: npm run android:images
// 준비: 에뮬레이터를 켜고 디버그 앱(gradle :app:assembleDebug)을 설치한다. ANDROID_HOME이 필요하다.
// 로그인하지 않고, 로그인 확인·예약 목록·신청서·제출은 모두 가짜로 응답한다. 실제 예약은 생기지 않고 개인정보도 나오지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { _android } from 'playwright';
import { FORM } from './mock-form.mjs';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'android', 'images');
const SITE = 'https://gjcenter.gjcs.or.kr/fmcs/3?facilities_type=T';
// 예시로 쓸 날짜(다음에 열리는 달). 달이 지나면 함께 바꾼다.
const OPEN = Date.UTC(2027, 0, 18, 0); // 1/18 09:00 KST
const DATES = ['2027-02-13', '2027-02-20'];
const PKG = 'io.github.dnrep00.yangbeol.debug';
const ACT = `${PKG}/io.github.dnrep00.yangbeol.MainActivity`;

const ADB = path.join(process.env.ANDROID_HOME || '', 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const sh = (...a) => execFileSync(ADB, ['shell', ...a], { encoding: 'utf8' });
const demo = (...a) => sh('am', 'broadcast', '-a', 'com.android.systemui.demo', ...a);
fs.mkdirSync(OUT, { recursive: true });

sh('pm', 'clear', PKG);
sh('cmd', 'locale', 'set-app-locales', PKG, '--locales', 'ko-KR');
sh('settings', 'put', 'global', 'sysui_demo_allowed', '1');
demo('-e', 'command', 'enter');
demo('-e', 'command', 'clock', '-e', 'hhmm', '0851');
demo('-e', 'command', 'notifications', '-e', 'visible', 'false');
sh('am', 'start', '-W', '-n', ACT);

const [device] = await _android.devices();
const p = await (await device.webView({ pkg: PKG })).page();
p.setDefaultTimeout(20000);
const ctx = p.context();
const json = (r, v) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(v) });
const lead = 8 * 60e3 + 12e3;
await ctx.addInitScript(`{let D=${OPEN - lead - Date.now()};const o=Date.now.bind(Date);Date.now=()=>o()+D+Number(sessionStorage.getItem('shot_jump')||0)}`);
await ctx.route('**/*', (r) => (r.request().method() === 'POST' ? r.abort() : r.fallback()));
await ctx.route(/check_login\.jsp/, (r) => json(r, { ISLOGIN: true, LOGIN_URL: '/fmcs/18' }));
const rents = [];
let opened = false;
await ctx.route(/rent_list/, (r) => json(r, { result_values: rents }));
await ctx.route(/rent_reservation_check/, (r) => json(r, { error: false }));
await ctx.route(/place_month_state_list/, async (r) => {
  const rows = JSON.parse((await (await r.fetch()).text()).trim());
  await json(r, opened ? rows.map((x) => (x.state_nm === '예약불가' ? { ...x, state_cd: '10', state_nm: '예약가능' } : x)) : rows);
});
await ctx.route(/action=write/, (r) => {
  if (r.request().method() === 'GET') return r.fulfill({ contentType: 'text/html;charset=utf-8', body: FORM(new URL(r.request().url()).searchParams) });
  const d = new URLSearchParams(r.request().postData() || '');
  const [, , st] = d.get('time_datas').split(';');
  rents.push({ rent_no: `예시-${rents.length + 1}`, state_cd: '10', rent_date: d.get('start_date').replace(/(....)(..)(..)/, '$1-$2-$3'), place_cd: d.get('place_code'), rent_time: `${st.slice(0, 2)}:${st.slice(2)}` });
  return r.fulfill({ contentType: 'text/html;charset=utf-8', body: '<!doctype html><meta name="viewport" content="width=device-width"><script>var MEM_NO="0"</script><h2 style="margin:40px 16px">시설대관 예약 신청완료</h2>' });
});

const h = (q) => p.locator(`#yb-helper ${q}`);
const shot = async (name) => {
  await new Promise((r) => setTimeout(r, 700));
  fs.writeFileSync(path.join(OUT, `${name}.png`), execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 5e7 }));
  console.log('저장:', name);
};
/** 손가락으로 누르듯 화면 좌표를 누른다 (달력과 키보드는 이렇게 해야 뜬다) */
async function tap(loc) {
  const b = await loc.boundingBox();
  const dpr = await p.evaluate(() => devicePixelRatio);
  const [x, y] = /WebView\{[^}]*? (\d+),(\d+)-/.exec(sh('dumpsys', 'activity', ACT)).slice(1).map(Number);
  sh('input', 'tap', String(Math.round(x + (b.x + b.width / 2) * dpr)), String(Math.round(y + (b.y + b.height / 2) * dpr)));
}
try {
  await p.goto(SITE, { waitUntil: 'domcontentloaded' });
  await h('#date').waitFor();
  await h('#date').fill(DATES[0]);
  await h('[data-slot]').first().waitFor();
  await tap(h('#date'));
  await p.waitForTimeout(1200);
  await shot('1-date');
  sh('input', 'keyevent', '4');
  await p.waitForTimeout(500);
  for (const [i, d] of DATES.entries()) {
    await h('#date').fill(d);
    await h('[data-slot]').first().waitFor();
    await h('[data-slot]').nth(1).click();
    if (!i) await shot('2-time');
    await h('#add').click();
    await p.waitForTimeout(200);
  }
  for (const c of [5, 6, 7]) await h(`[data-court="${c}"]`).click();
  await h('.panel').evaluate((el) => (el.scrollTop = 300));
  await shot('3-court');
  await h('.panel').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot('4-list');
  await p.goto(SITE, { waitUntil: 'domcontentloaded' });
  await h('#keep').waitFor();
  await shot('5-ask');
  await h('#keep').click();
  // 실제 예약 확인 창. 도구로 답해도 폰 화면에는 창이 남아 있어 뒤로 버튼으로 닫는다
  p.once('dialog', async (d) => {
    await new Promise((r) => setTimeout(r, 1200));
    await shot('6-confirm');
    await d.accept();
  });
  await h('#real-wait').click();
  await h('.big').waitFor();
  sh('input', 'keyevent', '4');
  await shot('7-wait');
  opened = true;
  demo('-e', 'command', 'clock', '-e', 'hhmm', '0900');
  await p.evaluate((at) => sessionStorage.setItem('shot_jump', at - Date.now() - 500), OPEN); // 오픈 0.5초 전으로 건너뛴다
  for (let i = 0; i < DATES.length; i++) {
    await p.locator('#yb-next').waitFor();
    if (!i) {
      await p.waitForLoadState('load');
      await tap(p.locator('#captcha'));
      await p.waitForTimeout(1800);
      await shot('8-captcha1');
    }
    await p.fill('#captcha', '000000');
    await p.locator('#yb-next').click();
    await p.locator('#yb-submit').waitFor();
    await p.waitForLoadState('load');
    if (!i) {
      await p.waitForTimeout(800);
      await tap(p.locator('#writeForm [name=captcha]'));
      await p.waitForTimeout(1800);
      await shot('9-captcha2');
    }
    await p.fill('#writeForm [name=captcha]', '000000');
    await p.locator('#yb-submit').click();
  }
  await h('#back').waitFor();
  await shot('10-done');
} catch (e) {
  console.error('실패:', e.message.split('\n')[0], '| 화면:', await h('#ui').innerText().catch(() => ''));
  process.exitCode = 1;
} finally {
  demo('-e', 'command', 'exit');
  await device.close();
}
process.exit();
