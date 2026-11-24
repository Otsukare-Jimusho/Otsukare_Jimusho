// 방(워크스페이스) 저장소: data/rooms.json 읽기/쓰기, 이름·규칙 검사, 규칙 버전(rulesRev/prevRules), 삭제·복원·정리.
//  - 로비(id 'lobby')는 항상 있다. 삭제할 수 없고 규칙 칸이 없다. 이름·기본 폴더만 바꿀 수 있다(이름 null = 언어별 기본 이름)
//  - 삭제는 deletedAt 시각만 남긴다. 서버가 시작할 때 purge()로 30일 지난 것만 지운다
//  - 모르는 필드(최상위·방 모두)는 그대로 보존한다. pos는 예약 이름
//  - 변경 함수는 메모리만 바꾼다. 저장은 호출하는 쪽이 save()로 한다 (기획서 v4 4.1·4.2·4.3, 업무 계획 3.1)
//  - 2단계(업무 계획 6.1·6.2): 사무소 공통 규칙 officeRules, 변경 이력 history(최신 30개), 방 기본 폴더 defaultCwd,
//    순서 바꾸기 reorder, 방 템플릿 templates(최대 20)
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { m, t } from '../public/i18n.js';
import { writeFileAtomic } from './safe-write.js'; // tmp+rename, Windows 잠금(EPERM 등)이면 잠깐 재시도
import { validateIntegration } from './integration.js'; // 방 작업 방식(none·git 통합)

export const LOBBY_ID = 'lobby';
export const RULES_MAX = 4000; // 글자(UTF-16 길이). additionalContext 1만 자 한도 안쪽에 머리말까지 들어가게
export const NAME_MAX = 20; // grapheme
export const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const HISTORY_MAX = 30; // 방·사무소 규칙마다 남기는 변경 이력 수 (오래된 것부터 버린다)
export const TEMPLATES_MAX = 20; // 사용자가 저장하는 방 템플릿 수
export const CWD_MAX = 1024; // 기본 폴더 경로 길이(UTF-16)
// 3단계(업무 계획 7.1·7.2)
// noShell의 Monitor: Monitor 도구도 명령을 실행한다 (G3-0 실측, PM 계약 변경)
export const LOCK_PRESETS = { noEdit: ['Edit', 'Write', 'NotebookEdit'], noShell: ['Bash', 'PowerShell', 'Monitor'], noWeb: ['WebFetch', 'WebSearch'], noSpawn: ['Agent'] };
export const LOCK_RULES_MAX = 30; // 직접 쓰는 deny 규칙 수
export const LOCK_RULE_MAX = 200; // 규칙 한 줄 길이
export const BUNDLES_MAX = 30; // 규칙 묶음 수
export const ROOM_BUNDLES_MAX = 5; // 방 하나에 붙이는 묶음 수
export const ROOM_AGENTS_MAX = 8; // 방 하나에 둘 수 있는 동료 수 (로비는 한도 없음: 방을 지우면 소속 동료가 로비로 가므로)
// 사무소 규칙 + 효과 방 규칙(방 규칙 + 붙은 묶음) 합친 길이 한도. additionalContext는 문자열당 1만 자이고
// 넘으면 모델에 앞 2천 자만 가므로 머리말(en 최악 2,588자)·지시 블록(2,094자) 몫을 남긴다 (PM 확정 11-20, dev3 실측). 효과 방 규칙 단독 한도도 같다
export const EFFECTIVE_TOTAL_MAX = 5000;
export const EFFECTIVE_MAX = EFFECTIVE_TOTAL_MAX;
export const LAYOUTS = ['grid', 'free'];
export const OFFICE_POS_ID = 'office'; // moveRoomPos에서 사무소 카드를 가리키는 id

// 화면이 번역하는 메시지 (i18n.js의 m())
export type Msg = { k: string; p?: Record<string, unknown> };
export type Err = { error: Msg };
// 성공 값 T 또는 { error }. 서로 상대 키를 undefined로 둬서 좁히지 않고도 r.error·r.room을 읽을 수 있다
export type Result<T> = (T & { error?: undefined }) | (Err & { [K in keyof T]?: undefined });
export type Locks = { presets: string[]; rules: string[] };
export type Pos = { x: number; y: number };
export type HistoryEntry = { at: number; kind: string; [k: string]: unknown };
export type Integration = { mode: string; branch: string | null; verify: string | null };
// rooms.json의 방. 로비에는 rules·rulesRev·prevRules·deletedAt 등이 없다(코드는 로비면 그 필드를 건드리지 않는다). 모르는 필드는 남긴다
export type Room = {
  id: string; name: string | null; order: number;
  rules: string; rulesRev: number; prevRules: string | null;
  defaultCwd?: string | null; createdAt?: number | null; deletedAt?: number | null; history?: HistoryEntry[];
  locks?: Locks; bundleIds?: string[]; pos?: Pos; integration?: Integration;
  [k: string]: unknown;
};
export type Bundle = { id: string; name: string; rules: string; rev: number; createdAt: number; history: HistoryEntry[]; [k: string]: unknown };
export type Template = { id: string; name: string; rules: string; defaultCwd: string | null; createdAt: number; locks?: Locks; [k: string]: unknown };
export type OfficeRules = { rules: string; rulesRev: number; prevRules: string | null; history: HistoryEntry[]; [k: string]: unknown };
export type RulesNow = { rulesRev: number; rules: string };
// 동료가 따를 방 규칙 (effectiveOf)
export type Effective = { roomId: string; rulesRev: number; name: string; rules: string; locks?: string[] };
export type RoomUpdate = { room: Room; rulesChanged: boolean; ownRulesChanged: boolean; bundlesChanged: boolean; cwdChanged: boolean; locksChanged: boolean; integrationChanged: boolean };
type RoomsData = {
  officeRules: OfficeRules | null; rooms: Room[]; templates: Template[];
  bundles?: Bundle[]; mapLayout?: string; officePos?: Pos; [k: string]: unknown;
};
// 규칙을 가진 것(방·사무소 규칙): setRules·revertSource가 함께 쓴다
type RulesTarget = { rules: string; rulesRev: number; prevRules: string | null; history?: HistoryEntry[] };
type Historied = { history?: HistoryEntry[] };
const LOCK_RULE = /^[A-Za-z_][\w-]*(\(.+\))?$/;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (s: string) => [...segmenter.segment(s)].map((x) => x.segment);
const fold = (s: unknown) => String(s).normalize('NFC').toLowerCase();
const clone = <T>(v: T): T => (v == null ? v : structuredClone(v));
const LINE_BREAK = new RegExp(`[\r\n${String.fromCharCode(0x2028, 0x2029)}]`); // 줄바꿈 문자(LS/PS 포함)

// 주입 블록의 머리말·구분선을 흉내 낸 줄 (overlay 모듈이 만드는 블록과 헷갈리지 않게 저장할 때 거부)
//  방 규칙·사무소 규칙·직업·추가 지시 블록의 구분선 모두 (instructions-overlay.js의 FAKE_LINE과 같은 모양)
const FAKE_LINE = [
  /^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i,
  /^===\s*방 규칙/, /^===\s*room rules/i,
  /^===\s*사무소 규칙/, /^===\s*office rules/i,
  /^===\s*직업·추가 지시/, /^===\s*job and extra instructions/i,
];

// 방 이름 검사. 통과하면 { name }(앞뒤 공백 제거), 아니면 { error }
export function validateName(name: unknown) {
  if (typeof name !== 'string' || !name.trim()) return { error: m('room.err.nameEmpty') };
  const v = name.trim().normalize('NFC');
  if (LINE_BREAK.test(v) || v.includes('#')) return { error: m('room.err.nameChars') };
  if (graphemes(v).length > NAME_MAX) return { error: m('room.err.nameTooLong', { max: NAME_MAX }) };
  return { name: v };
}

// 방·사무소 규칙 검사. 통과하면 { rules }(줄바꿈을 \n으로, 앞뒤 공백 제거), 아니면 { error }
export function validateRules(text: unknown) {
  if (text == null) text = '';
  if (typeof text !== 'string') return { error: m('room.err.rulesFake') };
  const rules = text.replace(/\r\n?/g, '\n').trim();
  if (rules.length > RULES_MAX) return { error: m('room.err.rulesTooLong', { max: RULES_MAX }) };
  for (const line of rules.split('\n')) {
    const s = line.trimStart();
    if (FAKE_LINE.some((re) => re.test(s))) return { error: m('room.err.rulesFake') };
  }
  return { rules };
}

// 방 기본 폴더 검사: 문자열·길이·절대 경로만 (폴더가 실제로 있는지는 index.js가 statSync로 본다)
//  빈 문자열·공백·null·undefined → { cwd: null } (해제)
export function validateCwd(value: unknown) {
  if (value == null) return { cwd: null };
  if (typeof value !== 'string') return { error: m('room.err.cwdInvalid') };
  const cwd = value.trim();
  if (!cwd) return { cwd: null };
  if (cwd.length > CWD_MAX || LINE_BREAK.test(cwd) || !isAbsolute(cwd)) return { error: m('room.err.cwdInvalid') };
  return { cwd };
}

// 방 잠금 검사: { presets: LOCK_PRESETS 키[], rules: deny 규칙[] }. null·undefined → 빈 잠금
//  presets는 LOCK_PRESETS 순서로, rules는 앞뒤 공백 제거·중복 제거(쓴 순서 유지)
export function validateLocks(locks: unknown): Result<{ locks: Locks }> {
  if (locks == null) return { locks: { presets: [], rules: [] } };
  if (typeof locks !== 'object' || Array.isArray(locks)) return { error: m('room.err.lockPreset', { preset: String(locks) }) };
  const { presets = [], rules = [] } = locks as { presets?: unknown; rules?: unknown };
  if (!Array.isArray(presets)) return { error: m('room.err.lockPreset', { preset: String(presets) }) };
  if (!Array.isArray(rules)) return { error: m('room.err.lockRule', { rule: String(rules) }) };
  for (const p of presets) if (typeof p !== 'string' || !Object.hasOwn(LOCK_PRESETS, p)) return { error: m('room.err.lockPreset', { preset: String(p) }) };
  const out: string[] = [];
  for (const r of rules) {
    if (typeof r !== 'string') return { error: m('room.err.lockRule', { rule: String(r) }) };
    const v = r.trim();
    if (!v) continue;
    if (v.length > LOCK_RULE_MAX) return { error: m('room.err.lockTooLong', { max: LOCK_RULE_MAX }) };
    if (LINE_BREAK.test(v) || !LOCK_RULE.test(v)) return { error: m('room.err.lockRule', { rule: v }) };
    if (!out.includes(v)) out.push(v);
  }
  if (out.length > LOCK_RULES_MAX) return { error: m('room.err.lockTooMany', { max: LOCK_RULES_MAX }) };
  return { locks: { presets: Object.keys(LOCK_PRESETS).filter((k) => presets.includes(k)), rules: out } };
}
// 파일에서 읽은 잠금: 항목별로 걸러 아는 프리셋·모양 맞는 규칙만 남긴다 (통째로 버리면 잠금이 조용히 풀린다 — qa D2-1)
//  규칙은 앞에서부터 LOCK_RULES_MAX개. 남는 게 없으면 null
export function sanitizeLocks(input: unknown): Locks | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as { presets?: unknown; rules?: unknown };
  const presets = Array.isArray(raw.presets) ? Object.keys(LOCK_PRESETS).filter((k) => (raw.presets as unknown[]).includes(k)) : [];
  const rules: string[] = [];
  for (const r of Array.isArray(raw.rules) ? raw.rules : []) {
    if (typeof r !== 'string') continue;
    const v = r.trim();
    if (!v || v.length > LOCK_RULE_MAX || LINE_BREAK.test(v) || !LOCK_RULE.test(v) || rules.includes(v)) continue;
    rules.push(v);
  }
  const locks = { presets, rules: rules.slice(0, LOCK_RULES_MAX) };
  return noLocks(locks) ? null : locks;
}
const noLocks = (l: Partial<Locks> | null | undefined): boolean => !l || (!l.presets?.length && !l.rules?.length);
const sameLocks = (a: Locks | null | undefined, b: Locks | null | undefined) => JSON.stringify(a ?? { presets: [], rules: [] }) === JSON.stringify(b ?? { presets: [], rules: [] });
// 잠금 → Claude Code deny 규칙 목록 (정렬·중복 제거)
export function denyRulesOf(locks: Partial<Locks> | null | undefined): string[] {
  if (noLocks(locks)) return [];
  return [...new Set([...(locks!.presets || []).flatMap((p) => LOCK_PRESETS[p as keyof typeof LOCK_PRESETS] || []), ...(locks!.rules || [])])].sort();
}

// 지도 자유 배치 좌표: 0~1 비율, 소수 3자리 (범위 밖은 끝으로 붙인다)
export function validatePos(input: unknown) {
  if (!input || typeof input !== 'object') return { error: m('room.err.posInvalid') };
  const pos = input as { x?: unknown; y?: unknown };
  const fix = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return { error: m('room.err.posInvalid') };
  return { pos: { x: fix(pos.x as number), y: fix(pos.y as number) } };
}
const validPos = (p: any): p is Pos => !!p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y); // 파일에서 읽은 값

// 방 규칙 + 붙은 묶음(bundleIds 순) → 효과 규칙 본문
export function combineRules(rules: string | null | undefined, bundles: { name: string; rules: string }[]): string {
  return [rules, ...bundles.map((b) => `### ${b.name}\n${b.rules}`)].filter(Boolean).join('\n\n');
}

const emptyData = (): RoomsData =>({ officeRules: null, rooms: [{ id: LOBBY_ID, name: null, order: 0 } as Room], templates: [] });

const HISTORY_KINDS = new Set(['created', 'rules', 'name', 'cwd', 'deleted', 'restored', 'locks', 'bundle']);
const normHistory = (h: unknown): HistoryEntry[] => (Array.isArray(h) ? h.filter((e) => e && typeof e === 'object' && HISTORY_KINDS.has(e.kind)).slice(-HISTORY_MAX) : []);

// 사무소 규칙: null 또는 { rules, rulesRev, prevRules, history }. 모르는 필드는 남긴다
function normOffice(o: any): OfficeRules | null { // 파일에서 읽은 값
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const office = { ...o };
  if (typeof office.rules !== 'string') office.rules = '';
  if (!Number.isInteger(office.rulesRev) || office.rulesRev < 0) office.rulesRev = 0;
  if (typeof office.prevRules !== 'string') office.prevRules = null;
  office.history = normHistory(office.history);
  return office;
}

// 템플릿: [{ id, name, rules, defaultCwd, createdAt }] — id·이름 없는 것, 겹치는 id는 버린다
function normTemplates(list: unknown): Template[] {
  const seen = new Set<string>();
  const out: Template[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id || seen.has(x.id)) continue;
    if (typeof x.name !== 'string' || !x.name.trim()) continue;
    seen.add(x.id);
    const t = { ...x, rules: typeof x.rules === 'string' ? x.rules : '', defaultCwd: typeof x.defaultCwd === 'string' && x.defaultCwd ? x.defaultCwd : null };
    if ('locks' in t) { const locks = sanitizeLocks(t.locks); if (locks) t.locks = locks; else delete t.locks; }
    out.push(t);
  }
  return out.slice(0, TEMPLATES_MAX);
}

// 규칙 묶음: [{ id, name, rules, rev, history, createdAt }] — id·이름·본문 없는 것, 겹치는 id는 버린다
function normBundles(list: unknown): Bundle[] {
  const seen = new Set<string>();
  const out: Bundle[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id || seen.has(x.id)) continue;
    if (typeof x.name !== 'string' || !x.name.trim() || typeof x.rules !== 'string' || !x.rules) continue;
    seen.add(x.id);
    out.push({ ...x, rev: Number.isInteger(x.rev) && x.rev > 0 ? x.rev : 1, history: normHistory(x.history) });
  }
  return out.slice(0, BUNDLES_MAX);
}

// 3단계 방 필드: 쓴 적이 있을 때만 키가 있다 (아무것도 안 쓰면 rooms.json 모양 그대로)
function normRoom3(room: any, bundleIds: Set<string>) { // 파일에서 읽은 방
  if ('pos' in room && !validPos(room.pos)) delete room.pos; // 숫자면 그대로 둔다(1a의 예약 필드). 0~1 자르기는 setPos에서
  if (room.id === LOBBY_ID) { delete room.locks; delete room.bundleIds; return; }
  if ('locks' in room) {
    const locks = sanitizeLocks(room.locks);
    if (locks) room.locks = locks; else delete room.locks;
  }
  if ('bundleIds' in room) {
    const ids = Array.isArray(room.bundleIds) ? [...new Set(room.bundleIds.filter((id: string) => bundleIds.has(id)))].slice(0, ROOM_BUNDLES_MAX) : [];
    if (ids.length) room.bundleIds = ids; else delete room.bundleIds;
  }
}

// 파일에서 읽은 값을 정리한다: 로비 보장, id 없는/겹치는 방 제거, 로비의 규칙·삭제 표시 제거. 모르는 필드는 남긴다
function normalize(raw: unknown): RoomsData {
  // 파일에서 읽은 값: 아래에서 필드마다 모양을 고친다
  const data: any = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : emptyData();
  data.officeRules = normOffice(data.officeRules);
  data.templates = normTemplates(data.templates);
  // 3단계 최상위 필드도 쓴 적이 있을 때만 남긴다
  if ('bundles' in data) { data.bundles = normBundles(data.bundles); if (!data.bundles.length) delete data.bundles; }
  if ('mapLayout' in data && !LAYOUTS.includes(data.mapLayout)) delete data.mapLayout;
  if ('officePos' in data && !validPos(data.officePos)) delete data.officePos;
  const bundleIds = new Set<string>((data.bundles || []).map((b: Bundle) => b.id));
  const seen = new Set<string>();
  const rooms: Room[] = [];
  for (const r of Array.isArray(data.rooms) ? data.rooms : []) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
    seen.add(r.id);
    const room = { ...r };
    if (room.id === LOBBY_ID) {
      delete room.rules; delete room.rulesRev; delete room.prevRules; delete room.deletedAt;
      if (typeof room.name !== 'string' || !room.name.trim()) room.name = null;
      room.order = 0;
      // 로비의 기본 폴더·이력은 바뀐 적이 있을 때만 생긴다 (처음엔 두 필드가 없음)
      if ('defaultCwd' in room && (typeof room.defaultCwd !== 'string' || !room.defaultCwd)) delete room.defaultCwd;
      if ('history' in room) room.history = normHistory(room.history);
    } else {
      if (typeof room.name !== 'string' || !room.name.trim()) room.name = room.id;
      if (typeof room.rules !== 'string') room.rules = '';
      if (!Number.isInteger(room.rulesRev) || room.rulesRev < 0) room.rulesRev = 0;
      if (typeof room.prevRules !== 'string') room.prevRules = null;
      if (typeof room.deletedAt !== 'number') room.deletedAt = null;
      if (typeof room.createdAt !== 'number') room.createdAt = null;
      if (typeof room.order !== 'number') room.order = rooms.length + 1;
      if (typeof room.defaultCwd !== 'string' || !room.defaultCwd) room.defaultCwd = null;
      room.history = normHistory(room.history);
    }
    normRoom3(room, bundleIds);
    rooms.push(room);
  }
  if (!seen.has(LOBBY_ID)) rooms.unshift({ id: LOBBY_ID, name: null, order: 0 } as Room);
  data.rooms = rooms;
  return data;
}

export function createRoomStore(file: string | null | undefined, { now = Date.now }: { now?: () => number } = {}) {
  let data = emptyData();
  if (file && existsSync(file)) {
    try {
      data = normalize(JSON.parse(readFileSync(file, 'utf8')));
    } catch (e) {
      // 깨진 파일은 덮어쓰기 전에 옆에 남겨 둔다
      console.error(t('console.readFail', { file: 'rooms.json' }), (e as Error).message);
      try { copyFileSync(file, `${file}.bad`); } catch { /* 남기지 못해도 기본값으로 계속한다 */ }
      data = emptyData();
    }
  }

  const find = (id: string): Room | null => data.rooms.find((r) => r.id === id) || null;
  const alive = (r: Room) => r.id !== LOBBY_ID && !r.deletedAt;
  // 살아 있는 방(로비 이름이 정해졌으면 로비도) 중에 같은 이름이 있는가 (대소문자 무시)
  const taken = (name: string | null, exceptId?: string) => data.rooms.some((r) => r.id !== exceptId && (alive(r) || (r.id === LOBBY_ID && r.name)) && fold(r.name) === fold(name));
  const newId = (prefix: string, exists: (id: string) => unknown) => {
    let id: string;
    do id = `${prefix}_${randomBytes(3).toString('hex')}`; while (exists(id));
    return id;
  };
  const liveIds = () => data.rooms.filter(alive).sort((a, b) => a.order - b.order).map((r) => r.id);
  const sorted = () => clone([...data.rooms].sort((a, b) => a.order - b.order));

  // 변경 이력 한 줄을 남긴다 (오래된 것 → 최신 순, 최신 HISTORY_MAX개)
  const record = (target: Historied, entry: { kind: string; [k: string]: unknown }) => {
    const h = Array.isArray(target.history) ? target.history : [];
    h.push({ at: now(), ...entry });
    target.history = h.slice(-HISTORY_MAX);
  };
  // 규칙을 바꾼다(방·사무소 공통). 실제로 달라질 때만 rev +1, 직전 본문 보관, 이력 { kind:'rules', rev, rules }
  const setRules = (target: RulesTarget, rules: string) => {
    if (rules === target.rules) return false;
    target.prevRules = target.rules;
    target.rules = rules;
    target.rulesRev += 1;
    record(target, { kind: 'rules', rev: target.rulesRev, rules });
    return true;
  };
  // 되돌릴 본문: rev가 없으면 prevRules, 있으면 이력에 남은 그 rev의 본문 → { rules } | { error }
  const revertSource = (target: RulesTarget, rev: unknown): Result<{ rules: string }> => {
    if (rev == null) return target.prevRules == null ? { error: m('room.err.noPrevRules') } : { rules: target.prevRules };
    const e = Number.isInteger(rev) ? [...(target.history || [])].reverse().find((x) => // findLast: lib ES2022에 없음
      x.kind === 'rules' && x.rev === rev && typeof x.rules === 'string') : null;
    return e ? { rules: e.rules as string } : { error: m('room.err.revNotFound', { rev: String(rev) }) };
  };
  const setName = (room: Room, name: string | null) => {
    if (room.name === name) return false;
    record(room, { kind: 'name', before: room.name, after: name });
    room.name = name;
    return true;
  };
  const setCwd = (room: Room, cwd: string | null) => {
    const before = room.defaultCwd ?? null;
    if (before === cwd) return false;
    room.defaultCwd = cwd;
    record(room, { kind: 'cwd', before, after: cwd });
    return true;
  };

  // ── 3단계: 잠금·묶음 ──
  const bundles = (): Bundle[] => data.bundles || [];
  const findBundle = (id: string): Bundle | null => bundles().find((b) => b.id === id) || null;
  const bundlesOf = (ids: string[] | undefined) => (ids || []).map(findBundle).filter((b): b is Bundle => !!b);
  // 방 규칙 + 묶음 합친 본문. over: 바꿀 값(rules·bundleIds·묶음 하나의 새 모습)을 미리 넣어 길이를 잰다
  const effectiveText = (room: Room, { rules = room.rules, bundleIds = room.bundleIds, bundle = null }: Over = {}) =>
    combineRules(rules, bundlesOf(bundleIds).map((b) => (bundle && b.id === bundle.id ? bundle : b)));
  // 바꾼 뒤 사무소 규칙 + 효과 방 규칙이 한도를 넘으면 오류. 이미 넘던 예전 데이터는 줄이거나 그대로인 변경까지 막지 않는다
  //  over.office: 바꿀 사무소 규칙 본문 (사무소 규칙을 고칠 때)
  type Over = { rules?: string; bundleIds?: string[]; bundle?: Bundle | null; office?: string; fresh?: boolean };
  const officeLen = () => data.officeRules?.rules?.length || 0;
  const tooLong = (room: Room, over: Over = {}): Err | null => {
    if (room.id === LOBBY_ID || room.deletedAt) return null; // 주입되지 않는 방은 재지 않는다
    const nextOffice = over.office ?? data.officeRules?.rules ?? '';
    const next = effectiveText(room, over).length + nextOffice.length;
    const before = over.fresh ? 0 : effectiveText(room).length + officeLen(); // fresh: 새로 만드는 방
    if (next <= EFFECTIVE_TOTAL_MAX || next <= before) return null;
    return nextOffice
      ? { error: m('room.err.totalTooLong', { max: EFFECTIVE_TOTAL_MAX, room: room.name }) }
      : { error: m('room.err.effectiveTooLong', { max: EFFECTIVE_TOTAL_MAX, room: room.name }) };
  };
  // 사무소 규칙을 이 본문으로 바꾸면 한도를 넘는 살아 있는 방이 있는가 (첫 방의 오류)
  const officeTooLong = (rules: string) => {
    for (const room of data.rooms) { const e = tooLong(room, { office: rules }); if (e) return e; }
    return null;
  };
  const usersOf = (bundleId: string) => data.rooms.filter((r) => r.bundleIds?.includes(bundleId));
  // 묶음 때문에 효과 규칙이 바뀐 방: rev +1, 이력 { kind:'bundle', rev, op, … } (방 자신의 규칙 본문·prevRules는 그대로)
  const bumpBundle = (room: Room, entry: { op: string; [k: string]: unknown }) => {
    room.rulesRev += 1;
    record(room, { kind: 'bundle', rev: room.rulesRev, ...entry });
  };
  const setBundleIds = (room: Room, ids: string[]) => {
    const before = room.bundleIds || [];
    if (JSON.stringify(before) === JSON.stringify(ids)) return false;
    if (ids.length) room.bundleIds = ids; else delete room.bundleIds;
    bumpBundle(room, { op: 'attach', before, after: ids });
    return true;
  };
  const setLocks = (room: Room, locks: Locks) => {
    const before = room.locks ?? { presets: [], rules: [] };
    if (sameLocks(before, locks)) return false;
    if (noLocks(locks)) delete room.locks; else room.locks = locks;
    record(room, { kind: 'locks', before, after: locks }); // 잠금은 rev를 올리지 않는다 (주입 블록과 별개)
    return true;
  };
  // 작업 방식: none이면 필드를 지운다(기본값). 이력 { kind:'integration', before, after }(mode 문자열)
  const setIntegration = (room: Room, integ: Integration | null) => {
    const before = room.integration ?? null;
    if (JSON.stringify(before) === JSON.stringify(integ)) return false;
    if (integ) room.integration = integ; else delete room.integration;
    record(room, { kind: 'integration', before: before?.mode ?? 'none', after: integ?.mode ?? 'none', branch: integ?.branch ?? null });
    return true;
  };
  const validBundleIds = (ids: unknown): Result<{ ids: string[] }> => {
    if (!Array.isArray(ids)) return { error: m('room.err.bundleNotFound') };
    const out = [...new Set(ids.map(String))];
    if (out.some((id) => !findBundle(id))) return { error: m('room.err.bundleNotFound') };
    if (out.length > ROOM_BUNDLES_MAX) return { error: m('room.err.bundleTooMany', { max: ROOM_BUNDLES_MAX }) };
    return { ids: out };
  };

  return {
    list: sorted,
    get: (roomId: string) => clone(find(roomId)),
    office: () => clone(data.officeRules),
    // 주입 계산용(hook 응답·publicAgent마다 불림): 이력을 복사하지 않고 지금 본문만. 빈 규칙이면 null
    officeCurrent: (): RulesNow | null => (data.officeRules?.rules ? { rulesRev: data.officeRules.rulesRev, rules: data.officeRules.rules } : null),
    officeRules: () => clone(data.officeRules), // 1a 이름 (호환)
    templates: () => clone(data.templates),
    // 지금 상태를 떠 두고, 돌려받은 함수를 부르면 그 상태로 되돌린다 (저장 실패 시 메모리를 디스크와 맞추는 용도)
    checkpoint() {
      const saved = clone(data);
      return () => { data = clone(saved); };
    },

    // opts: { rules?, defaultCwd? } (템플릿에서 만들 때). 규칙이 있으면 v1로 시작한다. 이력은 created (+ rules)
    create(name: unknown, opts: { rules?: unknown; defaultCwd?: unknown; locks?: unknown } = {}): Result<{ room: Room }> {
      const v = validateName(name);
      if (v.error) return v;
      if (taken(v.name)) return { error: m('room.err.nameTaken', { name: v.name }) };
      const r = validateRules(opts?.rules);
      if (r.error) return r;
      const c = validateCwd(opts?.defaultCwd);
      if (c.error) return c;
      const l = validateLocks(opts?.locks);
      if (l.error) return l;
      const order = Math.max(0, ...data.rooms.map((x) => x.order)) + 1;
      const room: Room = {
        id: newId('r', find), name: v.name, rules: '', rulesRev: 0, prevRules: null, defaultCwd: c.cwd,
        order, createdAt: now(), deletedAt: null, history: [],
      };
      const e = tooLong(room, { rules: r.rules, fresh: true });
      if (e) return e;
      record(room, { kind: 'created', name: v.name });
      if (r.rules) { setRules(room, r.rules); room.prevRules = null; } // 만들 때의 빈 본문으로 되돌릴 일은 없다
      setLocks(room, l.locks!); // 템플릿의 잠금 (없으면 아무것도 안 함)
      data.rooms.push(room);
      return { room: clone(room) };
    },

    // patch: { name?, rules?, defaultCwd? }. 로비는 이름·기본 폴더만(이름 null이면 기본 이름으로). 삭제된 방은 고칠 수 없다
    update(roomId: string, patch: { name?: unknown; rules?: unknown; defaultCwd?: unknown; integration?: unknown; locks?: unknown; bundleIds?: unknown } = {}): Result<RoomUpdate> {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      let name: string | null | undefined, rules: string | undefined, cwd: string | null | undefined;
      if ('name' in patch) {
        if (room.id === LOBBY_ID && (patch.name == null || patch.name === '')) name = null;
        else {
          const v = validateName(patch.name);
          if (v.error) return v;
          if (taken(v.name, room.id)) return { error: m('room.err.nameTaken', { name: v.name }) };
          name = v.name;
        }
      }
      if ('rules' in patch && patch.rules !== undefined) {
        if (room.id === LOBBY_ID) return { error: m('room.err.lobbyRules') };
        const v = validateRules(patch.rules);
        if (v.error) return v;
        rules = v.rules;
      }
      if ('defaultCwd' in patch) {
        const v = validateCwd(patch.defaultCwd);
        if (v.error) return v;
        cwd = v.cwd;
      }
      let integration: Integration | null | undefined;
      if ('integration' in patch && patch.integration !== undefined) {
        if (room.id === LOBBY_ID) return { error: m('room.err.integLobby') };
        const v = validateIntegration(patch.integration);
        if (v.error) return v;
        integration = v.integration;
      }
      let locks: Locks | undefined, bundleIds: string[] | undefined;
      if ('locks' in patch && patch.locks !== undefined) {
        const v = validateLocks(patch.locks);
        if (v.error) return v;
        // 로비: 빈 잠금(null 포함)은 무시, 실제 잠금이 있을 때만 오류 (PM 결정)
        if (room.id === LOBBY_ID) { if (!noLocks(v.locks!)) return { error: m('room.err.lockLobby') }; }
        else locks = v.locks;
      }
      if ('bundleIds' in patch && patch.bundleIds !== undefined) {
        if (room.id === LOBBY_ID) return { error: m('room.err.lobbyRules') };
        const v = validBundleIds(patch.bundleIds ?? []);
        if (v.error) return v;
        bundleIds = v.ids;
      }
      if (rules !== undefined || bundleIds !== undefined) {
        const e = tooLong(room, { rules: rules ?? room.rules, bundleIds: bundleIds ?? room.bundleIds });
        if (e) return e;
      }
      // 검사가 모두 통과한 뒤에 바꾼다 (이름만 바뀌고 규칙에서 실패하는 일이 없게)
      if (name !== undefined) setName(room, name);
      // rulesChanged: 효과 규칙(rev)이 바뀌었나 — 방 규칙 본문(ownRulesChanged) 또는 붙은 묶음(bundlesChanged)
      const ownRulesChanged = rules !== undefined && setRules(room, rules);
      const bundlesChanged = bundleIds !== undefined && setBundleIds(room, bundleIds);
      const cwdChanged = cwd !== undefined && setCwd(room, cwd);
      const locksChanged = locks !== undefined && setLocks(room, locks);
      const integrationChanged = integration !== undefined && setIntegration(room, integration);
      return { room: clone(room), rulesChanged: ownRulesChanged || bundlesChanged, ownRulesChanged, bundlesChanged, cwdChanged, locksChanged, integrationChanged };
    },

    // { rev? }: 없으면 직전 본문(prevRules), 있으면 이력에 남은 그 rev의 본문 → 새 rev
    revertRules(roomId: string, { rev }: { rev?: unknown } = {}): Result<{ room: Room; rulesChanged: boolean }> {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyRules') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      const src = revertSource(room, rev);
      if (src.error) return src;
      const e = tooLong(room, { rules: src.rules! });
      if (e) return e;
      const rulesChanged = setRules(room, src.rules!);
      return { room: clone(room), rulesChanged };
    },

    // ── 규칙 묶음 (여러 방이 함께 쓰는 규칙 조각) ──
    bundles: () => clone(bundles()),
    createBundle(name: unknown, rules: unknown): Result<{ bundle: Bundle }> {
      const v = validateName(name);
      if (v.error) return v;
      if (bundles().some((b) => fold(b.name) === fold(v.name))) return { error: m('room.err.bundleNameTaken', { name: v.name }) };
      const r = validateRules(rules);
      if (r.error) return r;
      if (!r.rules) return { error: m('room.err.bundleEmpty') };
      if (bundles().length >= BUNDLES_MAX) return { error: m('room.err.bundlesFull', { max: BUNDLES_MAX }) };
      const bundle: Bundle = { id: newId('b', findBundle), name: v.name, rules: r.rules, rev: 1, createdAt: now(), history: [] };
      record(bundle, { kind: 'created', name: v.name });
      record(bundle, { kind: 'rules', rev: 1, rules: r.rules });
      data.bundles = [...bundles(), bundle];
      return { bundle: clone(bundle) };
    },
    // 이름·본문이 바뀌면 묶음 rev +1, 그 묶음을 쓰는 방마다 rulesRev +1 → { bundle, roomIds, changed }
    updateBundle(bundleId: string, patch: { name?: unknown; rules?: unknown } = {}): Result<{ bundle: Bundle; roomIds: string[]; changed: boolean }> {
      const bundle = findBundle(bundleId);
      if (!bundle) return { error: m('room.err.bundleNotFound') };
      let name = bundle.name, rules = bundle.rules;
      if ('name' in patch && patch.name !== undefined) {
        const v = validateName(patch.name);
        if (v.error) return v;
        if (bundles().some((b) => b.id !== bundle.id && fold(b.name) === fold(v.name))) return { error: m('room.err.bundleNameTaken', { name: v.name }) };
        name = v.name;
      }
      if ('rules' in patch && patch.rules !== undefined) {
        const v = validateRules(patch.rules);
        if (v.error) return v;
        if (!v.rules) return { error: m('room.err.bundleEmpty') };
        rules = v.rules;
      }
      if (name === bundle.name && rules === bundle.rules) return { bundle: clone(bundle), roomIds: [], changed: false };
      const users = usersOf(bundle.id);
      for (const room of users) {
        const e = tooLong(room, { bundle: { ...bundle, name, rules } });
        if (e) return e;
      }
      if (name !== bundle.name) record(bundle, { kind: 'name', before: bundle.name, after: name });
      bundle.name = name;
      if (rules !== bundle.rules) { bundle.rules = rules; bundle.rev += 1; record(bundle, { kind: 'rules', rev: bundle.rev, rules }); }
      for (const room of users) bumpBundle(room, { op: 'edit', bundleId: bundle.id, name, rules });
      return { bundle: clone(bundle), roomIds: users.map((r) => r.id), changed: true };
    },
    // 쓰는 방에서 떼고 지운다 (복원 없음 — 방 이력에 그때 본문을 남긴다) → { bundle, roomIds }
    removeBundle(bundleId: string): Result<{ bundle: Bundle; roomIds: string[] }> {
      const bundle = findBundle(bundleId);
      if (!bundle) return { error: m('room.err.bundleNotFound') };
      const users = usersOf(bundle.id);
      for (const room of users) {
        const ids = room.bundleIds!.filter((id) => id !== bundle.id);
        if (ids.length) room.bundleIds = ids; else delete room.bundleIds;
        bumpBundle(room, { op: 'delete', bundleId: bundle.id, name: bundle.name, rules: bundle.rules });
      }
      data.bundles = bundles().filter((b) => b.id !== bundle.id);
      if (!data.bundles.length) delete data.bundles;
      return { bundle: clone(bundle), roomIds: users.map((r) => r.id) };
    },
    // 효과 규칙 본문(주입 계산용, 복사 없음): 방 규칙 + 붙은 묶음
    effectiveRules(roomId: string): string {
      const room = find(roomId);
      return room && room.id !== LOBBY_ID ? effectiveText(room) : '';
    },
    // 잠금 → deny 규칙 목록 (로비·없는 방 → [])
    denyRules(roomId: string): string[] {
      const room = find(roomId);
      return room && room.id !== LOBBY_ID ? denyRulesOf(room.locks) : [];
    },

    // ── 지도 배치 ──
    layout: () => data.mapLayout || 'grid',
    officePos: () => clone(data.officePos ?? null),
    setLayout(layout: unknown): Result<{ layout: string; changed: boolean }> {
      if (typeof layout !== 'string' || !LAYOUTS.includes(layout)) return { error: m('room.err.layoutInvalid') };
      const changed = (data.mapLayout || 'grid') !== layout;
      if (changed) data.mapLayout = layout;
      return { layout, changed };
    },
    // id: 방 id(로비 포함) 또는 'office' → { pos, changed }
    setPos(id: string, pos: unknown): Result<{ pos: Pos; changed: boolean }> {
      const v = validatePos(pos);
      if (v.error) return v;
      const at = v.pos;
      const same = (p: Pos | undefined) => p?.x === at.x && p?.y === at.y;
      if (id === OFFICE_POS_ID) {
        const changed = !same(data.officePos);
        data.officePos = v.pos;
        return { pos: clone(v.pos), changed };
      }
      const room = find(id);
      if (!room) return { error: m('room.err.notFound') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      const changed = !same(room.pos);
      room.pos = v.pos;
      return { pos: clone(v.pos), changed };
    },

    remove(roomId: string): Result<{ room: Room }> {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyFixed') };
      if (!room.deletedAt) { room.deletedAt = now(); record(room, { kind: 'deleted' }); }
      return { room: clone(room) };
    },

    // 되살린다. 그사이 같은 이름의 방이 생겼으면 " (2)", " (3)"…을 붙인다 (20 grapheme 안에 들도록 앞부분을 줄임)
    restore(roomId: string): Result<{ room: Room }> {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyFixed') };
      if (!room.deletedAt) return { room: clone(room) };
      let name: string | null = room.name;
      for (let n = 2; taken(name, room.id); n++) {
        const suffix = ` (${n})`;
        name = graphemes(room.name ?? '').slice(0, NAME_MAX - suffix.length).join('').trimEnd() + suffix;
      }
      // 합계 한도로 막지 않는다 (qa D2-3, PM 결정): 지운 방은 규칙을 고칠 수 없어 막으면 풀 길이 없고, 나눠 보내기로 주입은 깨지지 않는다.
      // 되살린 뒤에는 늘리는 변경만 거부된다 (tooLong의 예전 데이터 규칙)
      record(room, name === room.name ? { kind: 'restored' } : { kind: 'restored', before: room.name, after: name });
      room.name = name;
      room.deletedAt = null;
      return { room: clone(room) };
    },

    // ── 사무소 공통 규칙 (로비 포함 모든 동료) ──
    // 한 번도 쓰지 않았는데 빈 규칙을 저장하면 아무것도 만들지 않는다 (officeRules: null 유지 → S1)
    updateOffice({ rules }: { rules?: unknown } = {}): Result<{ office: OfficeRules | null; rulesChanged: boolean }> {
      const v = validateRules(rules);
      // 길이 초과 문구는 "방 규칙은…"이 아니라 사무소 규칙용으로 (qa N-1)
      if (v.error?.k === 'room.err.rulesTooLong') return { error: m('room.err.officeTooLong', { max: RULES_MAX }) };
      if (v.error) return v;
      if (!data.officeRules && !v.rules) return { office: null, rulesChanged: false };
      const e = officeTooLong(v.rules!);
      if (e) return e;
      if (!data.officeRules) data.officeRules = { rules: '', rulesRev: 0, prevRules: null, history: [] };
      const rulesChanged = setRules(data.officeRules, v.rules!);
      return { office: clone(data.officeRules), rulesChanged };
    },
    revertOffice({ rev }: { rev?: unknown } = {}): Result<{ office: OfficeRules | null; rulesChanged: boolean }> {
      if (!data.officeRules) return { error: m('room.err.noPrevRules') };
      const src = revertSource(data.officeRules, rev);
      if (src.error) return src;
      const e = officeTooLong(src.rules!);
      if (e) return e;
      const rulesChanged = setRules(data.officeRules, src.rules!);
      return { office: clone(data.officeRules), rulesChanged };
    },

    // ── 순서: ids = 로비를 뺀 살아 있는 방 id 전체(새 순서). 집합이 다르면(그사이 방이 생기거나 지워짐) reorderStale ──
    reorder(ids: unknown): Result<{ rooms: Room[]; changed: boolean }> {
      const cur = liveIds();
      if (!Array.isArray(ids) || ids.length !== cur.length || new Set(ids).size !== ids.length || !ids.every((id) => cur.includes(id))) {
        return { error: m('room.err.reorderStale') };
      }
      const changed = ids.some((id, i) => id !== cur[i]);
      ids.forEach((id, i) => { find(id)!.order = i + 1; });
      // 지운 방은 그 뒤로 (서로의 순서는 유지). 되살리면 끝 쪽에 나온다
      data.rooms.filter((r) => r.id !== LOBBY_ID && r.deletedAt).sort((a, b) => a.order - b.order)
        .forEach((r, i) => { r.order = ids.length + 1 + i; });
      return { rooms: sorted(), changed };
    },

    // ── 방 템플릿: 이름·규칙·기본 폴더·잠금을 담는다(묶음은 지워질 수 있어 넣지 않음, PM 결정). name이 없으면 방 이름 ──
    saveTemplate(roomId: string, name?: unknown): Result<{ template: Template }> {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyTemplate') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      const v = validateName(name == null || name === '' ? room.name : name);
      if (v.error) return v;
      if (data.templates.some((x) => fold(x.name) === fold(v.name))) return { error: m('room.err.templateNameTaken', { name: v.name }) };
      if (data.templates.length >= TEMPLATES_MAX) return { error: m('room.err.templatesFull', { max: TEMPLATES_MAX }) };
      const template: Template = {
        id: newId('t', (id) => data.templates.some((x) => x.id === id)),
        name: v.name, rules: room.rules || '', defaultCwd: room.defaultCwd ?? null, createdAt: now(),
      };
      if (room.locks) template.locks = clone(room.locks);
      data.templates.push(template);
      return { template: clone(template) };
    },
    removeTemplate(templateId: string): Result<{ template: Template }> {
      const i = data.templates.findIndex((x) => x.id === templateId);
      if (i < 0) return { error: m('room.err.templateNotFound') };
      const [template] = data.templates.splice(i, 1);
      return { template: clone(template) };
    },

    // 30일 지난 삭제 방을 지운다 → 지운 id 목록
    purge(): string[] {
      const limit = now() - PURGE_AFTER_MS;
      const gone = data.rooms.filter((r) => r.id !== LOBBY_ID && !!r.deletedAt && r.deletedAt <= limit).map((r) => r.id);
      if (gone.length) data.rooms = data.rooms.filter((r) => !gone.includes(r.id));
      return gone;
    },

    save(): boolean {
      if (!file) return false;
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileAtomic(file, JSON.stringify(data, null, 2));
        return true;
      } catch (e) {
        console.error(t('console.saveFail', { file: 'rooms.json' }), (e as Error).message);
        return false;
      }
    },
  };
}

// 동료가 실제로 있는 방 id: 없거나, 없는 방이거나, 삭제된 방이면 로비
export type RoomStore = ReturnType<typeof createRoomStore>;
// 이 모듈이 읽는 동료 필드
export type RoomAgent = { roomId?: string | null };

export function roomIdOf(agent: RoomAgent | null | undefined, store: Pick<RoomStore, 'get'>): string {
  const room = agent?.roomId ? store.get(agent.roomId) : null;
  return room && !room.deletedAt ? room.id : LOBBY_ID;
}

// 방에 동료를 더 둘 수 없으면 true (로비는 한도 없음). except: 옮기는 동료 자신은 세지 않는다
export function roomFull(roomId: string, agents: Iterable<RoomAgent>, store: Pick<RoomStore, 'get'>, except: RoomAgent | null = null): boolean {
  if (roomId === LOBBY_ID) return false;
  let n = 0;
  for (const a of agents) if (a !== except && roomIdOf(a, store) === roomId) n++;
  return n >= ROOM_AGENTS_MAX;
}

// 동료가 따라야 할 방 규칙: 로비·없는 방·삭제된 방·빈 규칙이면 null (기획서 2.2 effective)
//  3단계: rules = 방 규칙 + 붙은 묶음("### <이름>\n본문", bundleIds 순). 잠금이 있으면 locks(deny 규칙 string[])도 붙인다
export function effectiveOf(agent: RoomAgent | null | undefined, store: Pick<RoomStore, 'get'> & Partial<Pick<RoomStore, 'effectiveRules' | 'denyRules'>>): Effective | null {
  const id = roomIdOf(agent, store);
  if (id === LOBBY_ID) return null;
  const room = store.get(id)!;
  const rules = store.effectiveRules ? store.effectiveRules(id) : room.rules;
  if (!rules) return null;
  const eff: Effective = { roomId: room.id, rulesRev: room.rulesRev, name: room.name!, rules };
  const locks = store.denyRules ? store.denyRules(id) : [];
  if (locks.length) eff.locks = locks;
  return eff;
}

// 동료의 지금 방 잠금 → Claude Code deny 규칙 (정렬·중복 제거). 로비·소속 없음·삭제된 방·잠금 없음 → []
export function locksOf(agent: RoomAgent | null | undefined, store: Pick<RoomStore, 'get' | 'denyRules'>): string[] {
  const id = roomIdOf(agent, store);
  return id === LOBBY_ID ? [] : store.denyRules(id);
}

// 모든 동료(로비 포함)가 따라야 할 사무소 공통 규칙: 없거나 빈 규칙이면 null
export function officeEffectiveOf(store: Partial<Pick<RoomStore, 'officeCurrent'>> & Pick<RoomStore, 'office'>): RulesNow | null {
  if (typeof store.officeCurrent === 'function') return store.officeCurrent();
  const office = store.office();
  return office?.rules ? { rulesRev: office.rulesRev, rules: office.rules } : null;
}
