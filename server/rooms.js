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

export const LOBBY_ID = 'lobby';
export const RULES_MAX = 4000; // 글자(UTF-16 길이). additionalContext 1만 자 한도 안쪽에 머리말까지 들어가게
export const NAME_MAX = 20; // grapheme
export const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const HISTORY_MAX = 30; // 방·사무소 규칙마다 남기는 변경 이력 수 (오래된 것부터 버린다)
export const TEMPLATES_MAX = 20; // 사용자가 저장하는 방 템플릿 수
export const CWD_MAX = 1024; // 기본 폴더 경로 길이(UTF-16)

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (s) => [...segmenter.segment(s)].map((x) => x.segment);
const fold = (s) => String(s).normalize('NFC').toLowerCase();
const clone = (v) => (v == null ? v : structuredClone(v));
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
export function validateName(name) {
  if (typeof name !== 'string' || !name.trim()) return { error: m('room.err.nameEmpty') };
  const v = name.trim().normalize('NFC');
  if (LINE_BREAK.test(v) || v.includes('#')) return { error: m('room.err.nameChars') };
  if (graphemes(v).length > NAME_MAX) return { error: m('room.err.nameTooLong', { max: NAME_MAX }) };
  return { name: v };
}

// 방·사무소 규칙 검사. 통과하면 { rules }(줄바꿈을 \n으로, 앞뒤 공백 제거), 아니면 { error }
export function validateRules(text) {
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
export function validateCwd(value) {
  if (value == null) return { cwd: null };
  if (typeof value !== 'string') return { error: m('room.err.cwdInvalid') };
  const cwd = value.trim();
  if (!cwd) return { cwd: null };
  if (cwd.length > CWD_MAX || LINE_BREAK.test(cwd) || !isAbsolute(cwd)) return { error: m('room.err.cwdInvalid') };
  return { cwd };
}

const emptyData = () => ({ officeRules: null, rooms: [{ id: LOBBY_ID, name: null, order: 0 }], templates: [] });

const HISTORY_KINDS = new Set(['created', 'rules', 'name', 'cwd', 'deleted', 'restored']);
const normHistory = (h) => (Array.isArray(h) ? h.filter((e) => e && typeof e === 'object' && HISTORY_KINDS.has(e.kind)).slice(-HISTORY_MAX) : []);

// 사무소 규칙: null 또는 { rules, rulesRev, prevRules, history }. 모르는 필드는 남긴다
function normOffice(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const office = { ...o };
  if (typeof office.rules !== 'string') office.rules = '';
  if (!Number.isInteger(office.rulesRev) || office.rulesRev < 0) office.rulesRev = 0;
  if (typeof office.prevRules !== 'string') office.prevRules = null;
  office.history = normHistory(office.history);
  return office;
}

// 템플릿: [{ id, name, rules, defaultCwd, createdAt }] — id·이름 없는 것, 겹치는 id는 버린다
function normTemplates(list) {
  const seen = new Set();
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id || seen.has(x.id)) continue;
    if (typeof x.name !== 'string' || !x.name.trim()) continue;
    seen.add(x.id);
    out.push({ ...x, rules: typeof x.rules === 'string' ? x.rules : '', defaultCwd: typeof x.defaultCwd === 'string' && x.defaultCwd ? x.defaultCwd : null });
  }
  return out.slice(0, TEMPLATES_MAX);
}

// 파일에서 읽은 값을 정리한다: 로비 보장, id 없는/겹치는 방 제거, 로비의 규칙·삭제 표시 제거. 모르는 필드는 남긴다
function normalize(raw) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : emptyData();
  data.officeRules = normOffice(data.officeRules);
  data.templates = normTemplates(data.templates);
  const seen = new Set();
  const rooms = [];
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
    rooms.push(room);
  }
  if (!seen.has(LOBBY_ID)) rooms.unshift({ id: LOBBY_ID, name: null, order: 0 });
  data.rooms = rooms;
  return data;
}

export function createRoomStore(file, { now = Date.now } = {}) {
  let data = emptyData();
  if (file && existsSync(file)) {
    try {
      data = normalize(JSON.parse(readFileSync(file, 'utf8')));
    } catch (e) {
      // 깨진 파일은 덮어쓰기 전에 옆에 남겨 둔다
      console.error(t('console.readFail', { file: 'rooms.json' }), e.message);
      try { copyFileSync(file, `${file}.bad`); } catch { /* 남기지 못해도 기본값으로 계속한다 */ }
      data = emptyData();
    }
  }

  const find = (id) => data.rooms.find((r) => r.id === id) || null;
  const alive = (r) => r.id !== LOBBY_ID && !r.deletedAt;
  // 살아 있는 방(로비 이름이 정해졌으면 로비도) 중에 같은 이름이 있는가 (대소문자 무시)
  const taken = (name, exceptId) => data.rooms.some((r) => r.id !== exceptId && (alive(r) || (r.id === LOBBY_ID && r.name)) && fold(r.name) === fold(name));
  const newId = (prefix, exists) => {
    let id;
    do id = `${prefix}_${randomBytes(3).toString('hex')}`; while (exists(id));
    return id;
  };
  const liveIds = () => data.rooms.filter(alive).sort((a, b) => a.order - b.order).map((r) => r.id);
  const sorted = () => clone([...data.rooms].sort((a, b) => a.order - b.order));

  // 변경 이력 한 줄을 남긴다 (오래된 것 → 최신 순, 최신 HISTORY_MAX개)
  const record = (target, entry) => {
    const h = Array.isArray(target.history) ? target.history : [];
    h.push({ at: now(), ...entry });
    target.history = h.slice(-HISTORY_MAX);
  };
  // 규칙을 바꾼다(방·사무소 공통). 실제로 달라질 때만 rev +1, 직전 본문 보관, 이력 { kind:'rules', rev, rules }
  const setRules = (target, rules) => {
    if (rules === target.rules) return false;
    target.prevRules = target.rules;
    target.rules = rules;
    target.rulesRev += 1;
    record(target, { kind: 'rules', rev: target.rulesRev, rules });
    return true;
  };
  // 되돌릴 본문: rev가 없으면 prevRules, 있으면 이력에 남은 그 rev의 본문 → { rules } | { error }
  const revertSource = (target, rev) => {
    if (rev == null) return target.prevRules == null ? { error: m('room.err.noPrevRules') } : { rules: target.prevRules };
    const e = Number.isInteger(rev) ? (target.history || []).findLast((x) => x.kind === 'rules' && x.rev === rev && typeof x.rules === 'string') : null;
    return e ? { rules: e.rules } : { error: m('room.err.revNotFound', { rev: String(rev) }) };
  };
  const setName = (room, name) => {
    if (room.name === name) return false;
    record(room, { kind: 'name', before: room.name, after: name });
    room.name = name;
    return true;
  };
  const setCwd = (room, cwd) => {
    const before = room.defaultCwd ?? null;
    if (before === cwd) return false;
    room.defaultCwd = cwd;
    record(room, { kind: 'cwd', before, after: cwd });
    return true;
  };

  return {
    list: sorted,
    get: (roomId) => clone(find(roomId)),
    office: () => clone(data.officeRules),
    // 주입 계산용(hook 응답·publicAgent마다 불림): 이력을 복사하지 않고 지금 본문만. 빈 규칙이면 null
    officeCurrent: () => (data.officeRules?.rules ? { rulesRev: data.officeRules.rulesRev, rules: data.officeRules.rules } : null),
    officeRules: () => clone(data.officeRules), // 1a 이름 (호환)
    templates: () => clone(data.templates),
    // 지금 상태를 떠 두고, 돌려받은 함수를 부르면 그 상태로 되돌린다 (저장 실패 시 메모리를 디스크와 맞추는 용도)
    checkpoint() {
      const saved = clone(data);
      return () => { data = clone(saved); };
    },

    // opts: { rules?, defaultCwd? } (템플릿에서 만들 때). 규칙이 있으면 v1로 시작한다. 이력은 created (+ rules)
    create(name, opts = {}) {
      const v = validateName(name);
      if (v.error) return v;
      if (taken(v.name)) return { error: m('room.err.nameTaken', { name: v.name }) };
      const r = validateRules(opts?.rules);
      if (r.error) return r;
      const c = validateCwd(opts?.defaultCwd);
      if (c.error) return c;
      const order = Math.max(0, ...data.rooms.map((x) => x.order)) + 1;
      const room = {
        id: newId('r', find), name: v.name, rules: '', rulesRev: 0, prevRules: null, defaultCwd: c.cwd,
        order, createdAt: now(), deletedAt: null, history: [],
      };
      record(room, { kind: 'created', name: v.name });
      if (r.rules) { setRules(room, r.rules); room.prevRules = null; } // 만들 때의 빈 본문으로 되돌릴 일은 없다
      data.rooms.push(room);
      return { room: clone(room) };
    },

    // patch: { name?, rules?, defaultCwd? }. 로비는 이름·기본 폴더만(이름 null이면 기본 이름으로). 삭제된 방은 고칠 수 없다
    update(roomId, patch = {}) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      let name, rules, cwd;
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
      // 검사가 모두 통과한 뒤에 바꾼다 (이름만 바뀌고 규칙에서 실패하는 일이 없게)
      if (name !== undefined) setName(room, name);
      const rulesChanged = rules !== undefined && setRules(room, rules);
      const cwdChanged = cwd !== undefined && setCwd(room, cwd);
      return { room: clone(room), rulesChanged, cwdChanged };
    },

    // { rev? }: 없으면 직전 본문(prevRules), 있으면 이력에 남은 그 rev의 본문 → 새 rev
    revertRules(roomId, { rev } = {}) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyRules') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      const src = revertSource(room, rev);
      if (src.error) return src;
      const rulesChanged = setRules(room, src.rules);
      return { room: clone(room), rulesChanged };
    },

    remove(roomId) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyFixed') };
      if (!room.deletedAt) { room.deletedAt = now(); record(room, { kind: 'deleted' }); }
      return { room: clone(room) };
    },

    // 되살린다. 그사이 같은 이름의 방이 생겼으면 " (2)", " (3)"…을 붙인다 (20 grapheme 안에 들도록 앞부분을 줄임)
    restore(roomId) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyFixed') };
      if (!room.deletedAt) return { room: clone(room) };
      let name = room.name;
      for (let n = 2; taken(name, room.id); n++) {
        const suffix = ` (${n})`;
        name = graphemes(room.name).slice(0, NAME_MAX - suffix.length).join('').trimEnd() + suffix;
      }
      record(room, name === room.name ? { kind: 'restored' } : { kind: 'restored', before: room.name, after: name });
      room.name = name;
      room.deletedAt = null;
      return { room: clone(room) };
    },

    // ── 사무소 공통 규칙 (로비 포함 모든 동료) ──
    // 한 번도 쓰지 않았는데 빈 규칙을 저장하면 아무것도 만들지 않는다 (officeRules: null 유지 → S1)
    updateOffice({ rules } = {}) {
      const v = validateRules(rules);
      // 길이 초과 문구는 "방 규칙은…"이 아니라 사무소 규칙용으로 (qa N-1)
      if (v.error?.k === 'room.err.rulesTooLong') return { error: m('room.err.officeTooLong', { max: RULES_MAX }) };
      if (v.error) return v;
      if (!data.officeRules) {
        if (!v.rules) return { office: null, rulesChanged: false };
        data.officeRules = { rules: '', rulesRev: 0, prevRules: null, history: [] };
      }
      const rulesChanged = setRules(data.officeRules, v.rules);
      return { office: clone(data.officeRules), rulesChanged };
    },
    revertOffice({ rev } = {}) {
      if (!data.officeRules) return { error: m('room.err.noPrevRules') };
      const src = revertSource(data.officeRules, rev);
      if (src.error) return src;
      const rulesChanged = setRules(data.officeRules, src.rules);
      return { office: clone(data.officeRules), rulesChanged };
    },

    // ── 순서: ids = 로비를 뺀 살아 있는 방 id 전체(새 순서). 집합이 다르면(그사이 방이 생기거나 지워짐) reorderStale ──
    reorder(ids) {
      const cur = liveIds();
      if (!Array.isArray(ids) || ids.length !== cur.length || new Set(ids).size !== ids.length || !ids.every((id) => cur.includes(id))) {
        return { error: m('room.err.reorderStale') };
      }
      const changed = ids.some((id, i) => id !== cur[i]);
      ids.forEach((id, i) => { find(id).order = i + 1; });
      // 지운 방은 그 뒤로 (서로의 순서는 유지). 되살리면 끝 쪽에 나온다
      data.rooms.filter((r) => r.id !== LOBBY_ID && r.deletedAt).sort((a, b) => a.order - b.order)
        .forEach((r, i) => { r.order = ids.length + 1 + i; });
      return { rooms: sorted(), changed };
    },

    // ── 방 템플릿: 이름·규칙·기본 폴더만 담는다. name이 없으면 방 이름 ──
    saveTemplate(roomId, name) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyTemplate') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      const v = validateName(name == null || name === '' ? room.name : name);
      if (v.error) return v;
      if (data.templates.some((x) => fold(x.name) === fold(v.name))) return { error: m('room.err.templateNameTaken', { name: v.name }) };
      if (data.templates.length >= TEMPLATES_MAX) return { error: m('room.err.templatesFull', { max: TEMPLATES_MAX }) };
      const template = {
        id: newId('t', (id) => data.templates.some((x) => x.id === id)),
        name: v.name, rules: room.rules || '', defaultCwd: room.defaultCwd ?? null, createdAt: now(),
      };
      data.templates.push(template);
      return { template: clone(template) };
    },
    removeTemplate(templateId) {
      const i = data.templates.findIndex((x) => x.id === templateId);
      if (i < 0) return { error: m('room.err.templateNotFound') };
      const [template] = data.templates.splice(i, 1);
      return { template: clone(template) };
    },

    // 30일 지난 삭제 방을 지운다 → 지운 id 목록
    purge() {
      const limit = now() - PURGE_AFTER_MS;
      const gone = data.rooms.filter((r) => r.id !== LOBBY_ID && r.deletedAt && r.deletedAt <= limit).map((r) => r.id);
      if (gone.length) data.rooms = data.rooms.filter((r) => !gone.includes(r.id));
      return gone;
    },

    save() {
      if (!file) return false;
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileAtomic(file, JSON.stringify(data, null, 2));
        return true;
      } catch (e) {
        console.error(t('console.saveFail', { file: 'rooms.json' }), e.message);
        return false;
      }
    },
  };
}

// 동료가 실제로 있는 방 id: 없거나, 없는 방이거나, 삭제된 방이면 로비
export function roomIdOf(agent, store) {
  const room = agent?.roomId ? store.get(agent.roomId) : null;
  return room && !room.deletedAt ? room.id : LOBBY_ID;
}

// 동료가 따라야 할 방 규칙: 로비·없는 방·삭제된 방·빈 규칙이면 null (기획서 2.2 effective)
export function effectiveOf(agent, store) {
  const id = roomIdOf(agent, store);
  if (id === LOBBY_ID) return null;
  const room = store.get(id);
  if (!room.rules) return null;
  return { roomId: room.id, rulesRev: room.rulesRev, name: room.name, rules: room.rules };
}

// 모든 동료(로비 포함)가 따라야 할 사무소 공통 규칙: 없거나 빈 규칙이면 null
export function officeEffectiveOf(store) {
  if (typeof store.officeCurrent === 'function') return store.officeCurrent();
  const office = store.office();
  return office?.rules ? { rulesRev: office.rulesRev, rules: office.rules } : null;
}
