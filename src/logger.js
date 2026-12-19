// 콘솔 + 파일 로거. 비밀번호 등은 호출하는 쪽에서 절대 넘기지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fmtKST } from './time.js';

const COLORS = { info: '', ok: '\x1b[32m', warn: '\x1b[33m', error: '\x1b[31m', step: '\x1b[36m', debug: '\x1b[90m' };
const RESET = '\x1b[0m';

export function createLogger(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = fmtKST(Date.now()).replace(/[-: ]/g, '').slice(0, 14);
  const file = path.join(dir, `run-${stamp}.log`);

  const listeners = [];

  function write(level, args) {
    const msg = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const at = Date.now();
    const line = `${fmtKST(at)} [${level}] ${msg}`;
    if (level !== 'debug') console.log(`${COLORS[level] || ''}${line}${COLORS[level] ? RESET : ''}`);
    fs.appendFileSync(file, line + '\n');
    if (level === 'debug') return;
    for (const fn of listeners) {
      try {
        fn({ level, msg, at });
      } catch {
        /* 표시 실패는 무시 */
      }
    }
  }

  return {
    dir,
    file,
    stamp,
    /** 로그 한 줄마다 호출할 함수 등록 (대시보드 전달용) */
    listen: (fn) => listeners.push(fn),
    info: (...a) => write('info', a),
    ok: (...a) => write('ok', a),
    warn: (...a) => write('warn', a),
    error: (...a) => write('error', a),
    step: (...a) => write('step', a),
    debug: (...a) => write('debug', a),
  };
}

/** 화면 텍스트에서 전화번호·이메일·알려진 이름을 지운다 */
export function sanitize(text, secrets = []) {
  let t = String(text || '');
  t = t.replace(/01[016789][-\s]?\d{3,4}[-\s]?\d{4}/g, '[전화번호]');
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[이메일]');
  t = t.replace(/\d{4}-\d{2}-\d{2}(?=\s*\n?\s*주소)/g, '[생년월일]');
  for (const s of secrets) if (s && s.length >= 2) t = t.split(s).join('[이름]');
  return t;
}
