#!/usr/bin/env node
// 대시보드 서버: 127.0.0.1에서만 열리고, 토큰(.auth/ui-token, 처음 한 번 만들어 계속 씀)이 있어야 쓸 수 있다.
//   npm run ui            → 대시보드를 기본 브라우저로 연다
//   npm run ui -- --no-open  → 주소만 출력
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import {
  ROOT, CONFIG_DIR, ConfigError, readSettingsFile, readRequestsFile, mergeSettings,
  validateSettings, normalizeRequests, hasAccount,
} from './config.js';
import { COURTS } from './site.js';
import { createLogger } from './logger.js';
import { createEngine } from './engine.js';
import { serverNow } from './scheduler.js';
import { bookingWindow } from './time.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const portArg = args.find((a) => a.startsWith('--port='));

const log = createLogger(path.join(ROOT, 'logs'));
const engine = await createEngine({ log });
/**
 * 접속 토큰. 처음 한 번 만들어 .auth/ui-token(git 제외)에 두고 계속 쓴다.
 * 그래야 대시보드를 다시 켜도 열어 둔 탭·즐겨찾기 주소가 그대로 동작한다.
 * (다른 웹사이트는 이 값을 모르므로 Host/Origin 검사와 함께 보호 효과는 같다)
 */
function loadToken() {
  const file = path.join(ROOT, '.auth', 'ui-token');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{32}$/.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(16).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, t);
  } catch (e) {
    log.warn(`접속 주소를 저장하지 못했습니다. 다시 켜면 주소가 바뀝니다: ${e.message}`);
  }
  return t;
}
const token = loadToken();

// ── 설정 읽기/쓰기 ──

function readUiConfig() {
  const s = mergeSettings(readSettingsFile());
  const ui = s.courtPreferenceUi;
  const defaultCourts =
    ui && Array.isArray(ui.order)
      ? { order: ui.order.filter((c) => COURTS.includes(c)), fallback: ui.fallback !== false }
      : s.courtPreference.length === 12 && s.courtPreference.every((c, i) => c === i + 1)
        ? { order: [], fallback: true }
        : { order: s.courtPreference, fallback: false };
  const a = s.application;
  return {
    requests: readRequestsFile(),
    defaultCourts,
    application: { teamName: a.teamName || '', teamYn: a.teamYn, users: a.users, purpose: a.purpose },
    hasAccount: hasAccount(),
  };
}

function cleanRequest(r, i) {
  if (!r || typeof r !== 'object') throw new ConfigError(`요청 #${i + 1}: 형식 오류`);
  const out = { date: String(r.date || '') };
  const starts = (Array.isArray(r.start) ? r.start : [r.start]).filter(Boolean).map(String);
  out.start = starts.length === 1 ? starts[0] : starts;
  if (Array.isArray(r.courts) && r.courts.length) {
    out.courts = r.courts.map(Number);
    out.courtsFallback = !!r.courtsFallback;
  } else out.courts = 'any';
  out.count = Number(r.count) || 1;
  return out;
}

function writeJson(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function saveUiConfig(body) {
  const requests = (Array.isArray(body.requests) ? body.requests : []).map(cleanRequest);
  const dc = body.defaultCourts || {};
  const order = [...new Set((dc.order || []).map(Number))].filter((c) => COURTS.includes(c));
  const fallback = dc.fallback !== false;
  const courtPreference = order.length === 0 ? [...COURTS] : fallback ? [...order, ...COURTS.filter((c) => !order.includes(c))] : order;

  const file = readSettingsFile();
  const app = body.application || {};
  file.courtPreference = courtPreference;
  file.courtPreferenceUi = { order, fallback };
  file.application = {
    ...(file.application || {}),
    teamName: String(app.teamName ?? '').trim().slice(0, 30),
    teamYn: app.teamYn === 'Y' ? 'Y' : 'N',
    users: Number(app.users),
    purpose: String(app.purpose ?? '').trim(),
  };
  const merged = mergeSettings(file);
  validateSettings(merged);
  if (requests.length) normalizeRequests(requests, merged.courtPreference); // 형식 검사

  writeJson(path.join(CONFIG_DIR, 'settings.json'), JSON.stringify(file, null, 2) + '\n');
  const lines = requests.map((r) => '  ' + JSON.stringify(r));
  writeJson(path.join(CONFIG_DIR, 'requests.json'), lines.length ? `[\n${lines.join(',\n')}\n]\n` : '[]\n');
  log.info(`설정 저장: 예약 ${requests.length}건, 기본 코트 순서 ${courtPreference.join(',')}`);
}

// ── 사이트 조회 (캐시 10분) ──

const cache = new Map();
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

const monthInfo = (ym) =>
  cached(`m:${ym}`, async () => {
    const rows = await engine.publicApi.monthState(`${ym}-01`, '25');
    return rows.filter((r) => r.date.startsWith(ym)).map((r) => ({ date: r.date, state: r.state_nm }));
  });

const slotInfo = (date) =>
  cached(`s:${date}`, async () => {
    const rows = await engine.publicApi.timeTable(date, '25');
    return rows.map((r) => ({ name: r.time_nm, start: r.start, end: r.end, amount: r.amount }));
  });

// ── HTTP ──

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) {
        reject(new Error('요청이 너무 큽니다'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('JSON 형식 오류'));
      }
    });
    req.on('error', reject);
  });
}

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

let port;
const clients = new Set();

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
for (const ev of ['state', 'log', 'item', 'captcha', 'prompt']) {
  engine.events.on(ev, (data) => {
    for (const c of clients) sse(c, ev, data);
  });
}
setInterval(() => {
  for (const c of clients) c.write(': ping\n\n');
}, 20000).unref();

async function handle(req, res) {
  // 다른 웹사이트가 이 서버를 조작하지 못하게: Host/Origin 검사 + 토큰
  const host = req.headers.host || '';
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: 'host' });
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return send(res, 403, { error: 'origin' });

  const url = new URL(req.url, `http://${host}`);
  const p = url.pathname;

  if (req.method === 'GET' && p === '/') {
    if (!safeEq(url.searchParams.get('t'), token)) {
      return send(
        res,
        403,
        `<meta charset="utf-8"><div style="font:16px/1.7 sans-serif;padding:2rem;max-width:40rem">
<h2>주소가 올바르지 않습니다</h2>
<p>대시보드 주소 끝에는 <code>?t=…</code> 비밀 값이 붙어 있어야 합니다.</p>
<ol><li>이 탭을 닫습니다.</li>
<li>대시보드를 켠 <b>검은 창(run.cmd 또는 PowerShell)</b>에 나온 <code>http://127.0.0.1:${port}/?t=…</code> 주소를 통째로 복사해 엽니다.</li>
<li>또는 검은 창을 닫고 <b>run.cmd</b>를 다시 실행하면 올바른 주소로 브라우저가 열립니다.</li></ol>
<p style="color:#666">한 번 연 주소는 즐겨찾기에 넣어 두면 다음에도 그대로 쓸 수 있습니다.</p></div>`,
        'text/html; charset=utf-8',
      );
    }
    return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && STATIC[p]) {
    const [f, type] = STATIC[p];
    return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, f)), type);
  }
  if (req.method === 'GET' && p === '/favicon.ico') return send(res, 204, '');

  if (p === '/events') {
    if (!safeEq(url.searchParams.get('t'), token)) return send(res, 403, { error: 'token' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    sse(res, 'hello', engine.state());
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (!safeEq(req.headers['x-yb-token'], token)) return send(res, 403, { error: '토큰이 없습니다. 대시보드를 다시 여세요.' });
  if (req.method === 'POST' && !String(req.headers['content-type'] || '').startsWith('application/json')) {
    return send(res, 415, { error: 'JSON만 받습니다' });
  }

  try {
    if (req.method === 'GET' && p === '/api/config') return send(res, 200, readUiConfig());
    if (req.method === 'POST' && p === '/api/config') {
      if (engine.state().running) throw new ConfigError('실행 중에는 저장할 수 없습니다. 먼저 중지하세요.');
      saveUiConfig(await readBody(req));
      return send(res, 200, readUiConfig());
    }
    if (req.method === 'GET' && p === '/api/window') {
      const off = engine.offset();
      return send(res, 200, { ...bookingWindow(serverNow(off), mergeSettings(readSettingsFile()).openAt), offset: off });
    }
    if (req.method === 'GET' && p === '/api/month') {
      const ym = url.searchParams.get('ym') || '';
      if (!/^\d{4}-\d{2}$/.test(ym)) throw new ConfigError('ym 형식 오류');
      return send(res, 200, await monthInfo(ym));
    }
    if (req.method === 'GET' && p === '/api/slots') {
      const date = url.searchParams.get('date') || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ConfigError('date 형식 오류');
      return send(res, 200, await slotInfo(date));
    }
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, engine.state());
    if (req.method === 'POST' && p === '/api/start') {
      const b = await readBody(req);
      return send(res, 200, await engine.start({ mode: b.mode, dryRun: !!b.dryRun, retryFailed: !!b.retryFailed }));
    }
    if (req.method === 'POST' && p === '/api/stop') return send(res, 200, { stopped: engine.stop() });
    if (req.method === 'POST' && p === '/api/captcha') {
      const b = await readBody(req);
      const v = String(b.value || '').trim();
      if (!v || v.length > 10) throw new ConfigError('캡차를 입력하세요');
      engine.submitCaptcha(v);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/captcha/refresh') {
      engine.refreshCaptcha();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/continue') {
      engine.continuePrompt();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    const known = e instanceof ConfigError || /실행|예약|다시 시도|mode/.test(e.message);
    if (!known) log.warn(`대시보드 요청 오류 (${p}): ${e.message}`);
    return send(res, 400, { error: String(e.message || e).split('\n')[0] });
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => send(res, 500, { error: e.message }));
});

function listen(p0) {
  return new Promise((resolve, reject) => {
    const tryPort = (pp, left) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && left > 0) tryPort(pp + 1, left - 1);
        else reject(e);
      });
      server.listen(pp, '127.0.0.1', () => resolve(pp));
    };
    tryPort(p0, 10);
  });
}

port = await listen(portArg ? Number(portArg.split('=')[1]) : 8787);
const address = `http://127.0.0.1:${port}/?t=${token}`;
log.ok(`대시보드: ${address}`);
console.log('\n이 창을 닫으면 대시보드와 예약이 멈춥니다. 끝내려면 Ctrl+C.\n');

if (!noOpen) {
  const cmd =
    process.platform === 'win32' ? `start "" "${address}"` : process.platform === 'darwin' ? `open "${address}"` : `xdg-open "${address}"`;
  exec(cmd, (e) => e && log.warn(`브라우저를 자동으로 열지 못했습니다. 위 주소를 직접 여세요.`));
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log('\n종료 중...');
  for (const c of clients) c.end();
  server.close();
  await engine.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
