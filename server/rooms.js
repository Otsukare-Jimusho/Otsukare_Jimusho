// 방(워크스페이스) 저장소: data/rooms.json 읽기/쓰기, 이름·규칙 검사, 규칙 버전(rulesRev/prevRules), 삭제·복원·정리.
//  - 로비(id 'lobby')는 항상 있다. 삭제할 수 없고 규칙 칸이 없다. 이름만 바꿀 수 있다(null = 언어별 기본 이름)
//  - 삭제는 deletedAt 시각만 남긴다. 서버가 시작할 때 purge()로 30일 지난 것만 지운다
//  - 모르는 필드(최상위·방 모두)는 그대로 보존한다. pos는 예약 이름
//  - 변경 함수는 메모리만 바꾼다. 저장은 호출하는 쪽이 save()로 한다 (기획서 v4 4.1·4.2·4.3, 업무 계획 3.1)
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { m, t } from '../public/i18n.js';
import { writeFileAtomic } from './safe-write.js'; // tmp+rename, Windows 잠금(EPERM 등)이면 잠깐 재시도

export const LOBBY_ID = 'lobby';
export const RULES_MAX = 4000; // 글자(UTF-16 길이). additionalContext 1만 자 한도 안쪽에 머리말까지 들어가게
export const NAME_MAX = 20; // grapheme
export const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (s) => [...segmenter.segment(s)].map((x) => x.segment);
const fold = (s) => String(s).normalize('NFC').toLowerCase();
const clone = (v) => (v == null ? v : structuredClone(v));
const LINE_BREAK = new RegExp(`[\r\n${String.fromCharCode(0x2028, 0x2029)}]`); // 줄바꿈 문자(LS/PS 포함)

// 주입 블록의 머리말·구분선을 흉내 낸 줄 (overlay 모듈이 만드는 블록과 헷갈리지 않게 저장할 때 거부)
const FAKE_LINE = [/^\[\s*오츠카레 사무소\s*·/, /^\[\s*otsukare jimusho\s*·/i, /^===\s*방 규칙/, /^===\s*room rules/i];

// 방 이름 검사. 통과하면 { name }(앞뒤 공백 제거), 아니면 { error }
export function validateName(name) {
  if (typeof name !== 'string' || !name.trim()) return { error: m('room.err.nameEmpty') };
  const v = name.trim().normalize('NFC');
  if (LINE_BREAK.test(v) || v.includes('#')) return { error: m('room.err.nameChars') };
  if (graphemes(v).length > NAME_MAX) return { error: m('room.err.nameTooLong', { max: NAME_MAX }) };
  return { name: v };
}

// 방 규칙 검사. 통과하면 { rules }(줄바꿈을 \n으로, 앞뒤 공백 제거), 아니면 { error }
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

const emptyData = () => ({ officeRules: null, rooms: [{ id: LOBBY_ID, name: null, order: 0 }] });

// 파일에서 읽은 값을 정리한다: 로비 보장, id 없는/겹치는 방 제거, 로비의 규칙·삭제 표시 제거. 모르는 필드는 남긴다
function normalize(raw) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : emptyData();
  if (!('officeRules' in data)) data.officeRules = null;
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
    } else {
      if (typeof room.name !== 'string' || !room.name.trim()) room.name = room.id;
      if (typeof room.rules !== 'string') room.rules = '';
      if (!Number.isInteger(room.rulesRev) || room.rulesRev < 0) room.rulesRev = 0;
      if (typeof room.prevRules !== 'string') room.prevRules = null;
      if (typeof room.deletedAt !== 'number') room.deletedAt = null;
      if (typeof room.createdAt !== 'number') room.createdAt = null;
      if (typeof room.order !== 'number') room.order = rooms.length + 1;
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
  const newId = () => {
    let id;
    do id = `r_${randomBytes(3).toString('hex')}`; while (find(id));
    return id;
  };
  // 규칙을 바꾼다. 실제로 달라질 때만 rev +1, 직전 본문 보관
  const setRules = (room, rules) => {
    if (rules === room.rules) return false;
    room.prevRules = room.rules;
    room.rules = rules;
    room.rulesRev += 1;
    return true;
  };

  return {
    list: () => clone([...data.rooms].sort((a, b) => a.order - b.order)),
    get: (roomId) => clone(find(roomId)),
    officeRules: () => clone(data.officeRules),
    // 지금 상태를 떠 두고, 돌려받은 함수를 부르면 그 상태로 되돌린다 (저장 실패 시 메모리를 디스크와 맞추는 용도)
    checkpoint() {
      const saved = clone(data);
      return () => { data = clone(saved); };
    },

    create(name) {
      const v = validateName(name);
      if (v.error) return v;
      if (taken(v.name)) return { error: m('room.err.nameTaken', { name: v.name }) };
      const order = Math.max(0, ...data.rooms.map((r) => r.order)) + 1;
      const room = { id: newId(), name: v.name, rules: '', rulesRev: 0, prevRules: null, order, createdAt: now(), deletedAt: null };
      data.rooms.push(room);
      return { room: clone(room) };
    },

    // patch: { name?, rules? }. 로비는 이름만(null이면 기본 이름으로). 삭제된 방은 고칠 수 없다
    update(roomId, patch = {}) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      let name, rules;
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
      // 검사가 모두 통과한 뒤에 바꾼다 (이름만 바뀌고 규칙에서 실패하는 일이 없게)
      if (name !== undefined) room.name = name;
      const rulesChanged = rules !== undefined && setRules(room, rules);
      return { room: clone(room), rulesChanged };
    },

    revertRules(roomId) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyRules') };
      if (room.deletedAt) return { error: m('room.err.deleted') };
      if (room.prevRules == null) return { error: m('room.err.noPrevRules') };
      const rulesChanged = setRules(room, room.prevRules);
      return { room: clone(room), rulesChanged };
    },

    remove(roomId) {
      const room = find(roomId);
      if (!room) return { error: m('room.err.notFound') };
      if (room.id === LOBBY_ID) return { error: m('room.err.lobbyFixed') };
      if (!room.deletedAt) room.deletedAt = now();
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
      room.name = name;
      room.deletedAt = null;
      return { room: clone(room) };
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
