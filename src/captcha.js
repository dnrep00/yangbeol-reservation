// 사람이 캡차를 입력할 때까지 기다리는 로직 + 터미널 입력.
// 캡차를 자동으로 풀지 않는다 (OCR, 외부 서비스, 음성 인식 모두 금지).
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

/** 터미널 한 줄 입력 대기 (여러 곳에서 공유) */
export function createTerminal() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const waiters = [];
  rl.on('line', (line) => {
    const w = waiters.shift();
    if (w) w(line.trim());
  });
  return {
    /** 다음 줄을 기다린다. cancel()로 취소 가능 */
    nextLine() {
      let resolveFn;
      const p = new Promise((r) => { resolveFn = r; waiters.push(r); });
      p.cancel = () => {
        const i = waiters.indexOf(resolveFn);
        if (i >= 0) waiters.splice(i, 1);
      };
      return p;
    },
    async ask(message) {
      process.stdout.write(`${message} `);
      return this.nextLine();
    },
    close() { rl.close(); },
  };
}

/**
 * 브라우저 안 캡차 입력란(#captcha)에서 Enter를 가로채 프로그램에 알린다.
 * 사이트의 Enter 기본 동작은 막고, 버튼 클릭은 프로그램이 한다 (중복 클릭 방지).
 */
export async function installCaptchaHook(context) {
  const em = new EventEmitter();
  await context.exposeBinding('__ybCaptchaEnter', (_source, value) => em.emit('enter', value));
  await context.addInitScript(() => {
    const signal = () => {
      const input = document.getElementById('captcha');
      const v = String(input?.value || '').trim();
      if (!v) {
        input?.focus();
        return;
      }
      if (typeof window.__ybCaptchaEnter === 'function') window.__ybCaptchaEnter(v);
    };
    // 캡차 입력란에서 Enter
    document.addEventListener(
      'keydown',
      (e) => {
        const t = e.target;
        if ((e.key === 'Enter' || e.keyCode === 13) && t && t.id === 'captcha') {
          e.preventDefault();
          e.stopImmediatePropagation();
          signal();
        }
      },
      true,
    );
    // 사이트의 캡차 [확인] 버튼 → 사이트 검사(캡차 소진 가능성)를 막고 "입력 완료"로 처리
    document.addEventListener(
      'click',
      (e) => {
        const btn = e.target && e.target.closest && e.target.closest('button.process_captcha_check');
        if (btn) {
          e.preventDefault();
          e.stopImmediatePropagation();
          signal();
        }
      },
      true,
    );
  });
  return em;
}

async function showBanner(page, text, color = '#c62828') {
  await page
    .evaluate(
      ([t, c]) => {
        let b = document.getElementById('__yb_banner');
        if (!b) {
          b = document.createElement('div');
          b.id = '__yb_banner';
          Object.assign(b.style, {
            position: 'fixed', top: '0', left: '0', right: '0', zIndex: '2147483647',
            color: '#fff', font: 'bold 18px sans-serif', padding: '10px', textAlign: 'center',
            boxShadow: '0 2px 6px rgba(0,0,0,.3)',
          });
          document.body.appendChild(b);
        }
        b.style.background = c;
        b.textContent = t;
      },
      [text, color],
    )
    .catch(() => {});
}

export const clearBanner = (page) =>
  page.evaluate(() => document.getElementById('__yb_banner')?.remove()).catch(() => {});

/**
 * 캡차 그림을 base64 PNG로 꺼낸다 (대시보드에 보여 주기 위해).
 * 창이 뒤에 있거나 최소화돼도 되도록 화면 캡처 대신 canvas로 복사한다.
 */
export async function captchaImage(page) {
  return page
    .evaluate(async () => {
      const img = document.getElementById('captcha_string_image');
      if (!img) return null;
      if (!img.complete || !img.naturalWidth) {
        await new Promise((r) => {
          img.addEventListener('load', r, { once: true });
          img.addEventListener('error', r, { once: true });
          setTimeout(r, 3000);
        });
      }
      if (!img.naturalWidth) return null;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/png');
    })
    .catch(() => null);
}

/** 사이트의 캡차 새로고침 버튼을 누르고 새 그림이 뜰 때까지 기다린다 */
export async function reloadCaptcha(page) {
  const before = await page.locator('#captcha_string_image').first().getAttribute('src').catch(() => '');
  await page.locator('button.process_captcha_reload').first().click().catch(() => {});
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const now = await page.locator('#captcha_string_image').first().getAttribute('src').catch(() => '');
    if (now && now !== before) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await page.locator('#captcha').first().fill('').catch(() => {});
}

/**
 * 캡차 입력을 기다린다.
 * 사람이 브라우저 입력란에서 Enter → 즉시 반환.
 * ui가 있으면 대시보드에 캡차 그림을 보내고, 대시보드에서 입력한 값을 입력란에 넣는다.
 * ui가 없으면 백업으로 터미널 Enter (입력란에 값이 있을 때만).
 * @returns {Promise<{ok:boolean, reason?:string, source?:string}>}
 */
export async function waitForCaptcha({ page, hook, term, label, timeoutMs, log, ui, signal }) {
  const input = page.locator('#captcha').first();
  await input.waitFor({ state: 'visible', timeout: 10000 });
  if (!ui) await page.bringToFront().catch(() => {});
  await input.scrollIntoViewIfNeeded().catch(() => {});
  await input.fill('').catch(() => {});
  await input.focus().catch(() => {});
  await showBanner(page, `${label} — 캡차 입력 후 Enter (또는 [확인])`);
  process.stdout.write('\x07');
  log.step(
    ui
      ? `${label} → 대시보드(또는 브라우저)에서 캡차를 입력하고 Enter`
      : `${label} → 브라우저에서 캡차를 입력하고 Enter 또는 [확인] (터미널 Enter도 가능)`,
  );
  if (signal?.aborted) return { ok: false, reason: 'stopped' };

  let sending = Promise.resolve();
  const sendImage = () => {
    sending = sending.then(async () => {
      const image = await captchaImage(page);
      if (!done) ui.showCaptcha({ label, image });
    });
    return sending;
  };
  let done = false;
  if (ui) await sendImage();

  return new Promise((resolve) => {
    let linePromise;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      hook.off('enter', onEnter);
      page.off('framenavigated', onNav);
      if (ui) {
        ui.off('submit', onSubmit);
        ui.off('refresh', onRefresh);
        ui.clearCaptcha();
      }
      signal?.off?.('abort', onAbort);
      linePromise?.cancel?.();
      clearBanner(page);
      resolve(r);
    };
    const onAbort = () => finish({ ok: false, reason: 'stopped' });
    signal?.on?.('abort', onAbort);
    const onSubmit = async (value) => {
      const v = String(value || '').trim();
      if (!v || done) return;
      await input.fill(v).catch(() => {});
      finish({ ok: true, source: 'ui' });
    };
    const onRefresh = async () => {
      if (done) return;
      await reloadCaptcha(page);
      if (!done) await sendImage();
    };
    if (ui) {
      ui.on('submit', onSubmit);
      ui.on('refresh', onRefresh);
    }
    const onEnter = () => finish({ ok: true, source: 'browser' });
    hook.on('enter', onEnter);
    // 사람이 사이트 버튼([대관신청]/[시설예약신청])을 직접 눌러 화면이 바뀐 경우
    const noHash = (u) => String(u).split('#')[0];
    const startUrl = noHash(page.url());
    const onNav = (frame) => {
      // 달력 날짜 클릭 같은 #해시 이동은 무시
      if (frame === page.mainFrame() && noHash(frame.url()) !== startUrl) finish({ ok: true, source: 'navigated' });
    };
    page.on('framenavigated', onNav);

    const listenTerminal = () => {
      linePromise = term.nextLine();
      linePromise.then(async () => {
        if (done) return;
        const v = await input.inputValue().catch(() => '');
        if (v.trim()) finish({ ok: true, source: 'terminal' });
        else {
          log.warn('캡차 입력란이 비어 있습니다. 브라우저에서 입력하세요.');
          listenTerminal();
        }
      });
    };
    if (!ui) listenTerminal();

    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
  });
}
