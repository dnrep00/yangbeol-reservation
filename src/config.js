// 설정 파일 로드와 검증, CLI 인자 해석.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COURTS } from './site.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_DIR = path.join(ROOT, 'config');

export const DEFAULT_SETTINGS = {
  openAt: 'auto',
  preLoginMinutes: 10,
  keepAliveSeconds: 120,
  dryRun: true,
  captchaTimeoutSeconds: 120,
  maxRetriesPerItem: 2,
  openPollSeconds: 60,
  courtPreference: [...COURTS],
  browserChannel: 'chrome',
  slowMo: 0,
  application: {
    teamName: '',
    teamYn: 'N',
    users: 4,
    purpose: '테니스 운동',
    title: '',
    tel: '',
    memberName: '',
    mobileTel: '',
  },
};

export class ConfigError extends Error {}

function readJson(file, { required = true } = {}) {
  if (!fs.existsSync(file)) {
    if (required) throw new ConfigError(`설정 파일이 없습니다: ${path.relative(ROOT, file)}`);
    return undefined;
  }
  const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`JSON 형식 오류 (${path.relative(ROOT, file)}): ${e.message}`);
  }
}

export function parseArgs(argv) {
  const args = { now: false, dryRun: undefined, observe: false, check: false, help: false, reqs: [], at: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new ConfigError(`${a} 뒤에 값이 필요합니다`);
      return argv[++i];
    };
    switch (a) {
      case '--now': args.now = true; break;
      case '--dry-run': args.dryRun = true; break;
      case '--submit': args.dryRun = false; break;
      case '--observe': args.observe = true; break;
      case '--check': args.check = true; break;
      case '--req': args.reqs.push(parseReqString(next())); break;
      case '--at': args.at = next(); break;
      case '-h': case '--help': args.help = true; break;
      default: throw new ConfigError(`알 수 없는 옵션: ${a}`);
    }
  }
  return args;
}

/** "2027-01-09 08:00 any", "2027-01-09 08:00,10:00 5,6,7 x2", "2027-01-23 2부 any" */
export function parseReqString(s) {
  const t = s.trim().split(/\s+/);
  if (t.length < 2) throw new ConfigError(`--req 형식 오류: "${s}" (예: "2027-01-09 08:00 any")`);
  const [date, slotStr, courtStr = 'any', countStr] = t;
  const slots = slotStr.split(',');
  const item = { date, courts: courtStr === 'any' ? 'any' : courtStr.split(',').map(Number) };
  item.start = slots;
  if (countStr) {
    const m = /^x(\d+)$/i.exec(countStr);
    if (!m) throw new ConfigError(`--req 면 수 형식 오류: "${countStr}" (예: x2)`);
    item.count = Number(m[1]);
  }
  return item;
}

function toArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function parseSlotToken(tok, where) {
  const s = String(tok).trim();
  let m;
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(s))) return { start: `${m[1].padStart(2, '0')}:${m[2]}` };
  if (/^\d+부$/.test(s)) return { part: s };
  throw new ConfigError(`${where}: 시간 형식 오류 "${s}" (예: "08:00" 또는 "2부")`);
}

export function normalizeRequests(list, courtPreference) {
  if (!Array.isArray(list) || list.length === 0) throw new ConfigError('예약 희망 목록이 비어 있습니다 (config/requests.json 또는 --req)');
  const out = [];
  list.forEach((item, i) => {
    const where = `요청 #${i + 1}`;
    if (!item || typeof item !== 'object') throw new ConfigError(`${where}: 객체가 아닙니다`);
    if (!isValidDate(item.date)) throw new ConfigError(`${where}: 날짜 형식 오류 "${item.date}" (예: "2027-01-09")`);

    const tokens = [...toArray(item.start), ...toArray(item.part)];
    if (tokens.length === 0) throw new ConfigError(`${where}: start(시작시각) 또는 part(회차)가 필요합니다`);
    const slots = tokens.map((t) => parseSlotToken(t, where));

    let courts;
    const courtsAny = item.courts === undefined || item.courts === 'any';
    if (courtsAny) courts = [...courtPreference];
    else {
      courts = [...new Set(toArray(item.courts).map(Number))];
      if (courts.length === 0 || courts.some((c) => !COURTS.includes(c))) throw new ConfigError(`${where}: 코트 번호는 1~12 입니다`);
      // 지정한 코트가 다 차면 나머지 코트도 시도
      if (item.courtsFallback) courts.push(...COURTS.filter((c) => !courts.includes(c)));
    }

    const count = item.count === undefined ? 1 : Number(item.count);
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new ConfigError(`${where}: count는 1~12 정수`);

    const sameCourt = item.sameCourt !== false;
    const groups = sameCourt ? [slots] : slots.map((s) => [s]);
    groups.forEach((g, gi) => {
      out.push({ id: groups.length > 1 ? `${i + 1}.${gi + 1}` : String(i + 1), date: item.date, slots: g, courts, courtsAny, count, raw: item });
    });
  });
  return out;
}

export function validateSettings(s) {
  const err = (m) => { throw new ConfigError(`settings.json: ${m}`); };
  if (s.openAt !== 'auto' && Number.isNaN(Date.parse(s.openAt))) err('openAt은 "auto" 또는 날짜시각 문자열');
  for (const k of ['preLoginMinutes', 'keepAliveSeconds', 'captchaTimeoutSeconds', 'maxRetriesPerItem', 'openPollSeconds', 'slowMo']) {
    if (typeof s[k] !== 'number' || s[k] < 0) err(`${k}는 0 이상의 숫자`);
  }
  if (s.keepAliveSeconds < 30) err('keepAliveSeconds는 30 이상');
  if (typeof s.dryRun !== 'boolean') err('dryRun은 true/false');
  if (!Array.isArray(s.courtPreference) || s.courtPreference.some((c) => !COURTS.includes(c))) err('courtPreference는 1~12 코트 번호 배열');
  const a = s.application;
  if (!['Y', 'N'].includes(a.teamYn)) err('application.teamYn은 "Y" 또는 "N"');
  if (!Number.isInteger(a.users) || a.users < 2 || a.users > 8) err('application.users는 2~8 (코트당 2~8명)');
  if (!a.purpose || String(a.purpose).length > 50) err('application.purpose는 1~50자');
}

/** settings.json 파일 내용 그대로 (없으면 빈 객체) */
export const readSettingsFile = () => readJson(path.join(CONFIG_DIR, 'settings.json'), { required: false }) || {};
/** requests.json 파일 내용 그대로 (없으면 빈 배열) */
export const readRequestsFile = () => readJson(path.join(CONFIG_DIR, 'requests.json'), { required: false }) || [];

/** requests.json 저장 (한 줄에 한 건). 쓰다가 멈춰도 원본이 깨지지 않게 임시 파일을 거친다 */
export function writeRequestsFile(list) {
  const file = path.join(CONFIG_DIR, 'requests.json');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, list.length ? `[\n${list.map((r) => '  ' + JSON.stringify(r)).join(',\n')}\n]\n` : '[]\n');
  fs.renameSync(tmp, file);
}

export function mergeSettings(fileSettings) {
  return {
    ...DEFAULT_SETTINGS,
    ...fileSettings,
    application: { ...DEFAULT_SETTINGS.application, ...(fileSettings.application || {}) },
  };
}

/** 계정 정보가 있는지만 확인한다 (값은 밖으로 넘기지 않는다) */
export function hasAccount() {
  if (process.env.YB_USER_ID && process.env.YB_PASSWORD) return true;
  try {
    const a = readJson(path.join(CONFIG_DIR, 'account.json'), { required: false });
    return !!(a && a.userId && a.password);
  } catch {
    return false;
  }
}

export function loadConfig(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) return { args };

  const settings = mergeSettings(readSettingsFile());
  if (args.dryRun !== undefined) settings.dryRun = args.dryRun;
  if (args.at) settings.openAt = args.at;
  validateSettings(settings);

  let account;
  if (process.env.YB_USER_ID && process.env.YB_PASSWORD) {
    account = { userId: process.env.YB_USER_ID, password: process.env.YB_PASSWORD };
  } else {
    const a = readJson(path.join(CONFIG_DIR, 'account.json'), { required: false });
    if (!a) throw new ConfigError('계정 정보가 없습니다. config/account.example.json을 config/account.json으로 복사해 아이디/비밀번호를 넣으세요.');
    account = a;
  }
  if (!account.userId || !account.password) throw new ConfigError('account.json에 userId와 password가 필요합니다');

  const rawReqs = args.reqs.length ? args.reqs : readJson(path.join(CONFIG_DIR, 'requests.json'));
  const requests = normalizeRequests(rawReqs, settings.courtPreference);

  return { args, settings, account, requests };
}
