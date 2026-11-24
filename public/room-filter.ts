// 전장·로그·파티 방 필터 (기획서 v4 5장 2단계, 업무 계획 6.1): 화면만 거른다. 서버 목록은 그대로
//  - 퀘스트 바의 방 선택(로비/각 방 — "전체"는 없다) 하나가 전장(#field-zone)·로그·하단 파티 칸을 함께 거른다
//  - 로그는 entry.roomId가 선택한 방이거나, entry.agentId 동료가 **지금** 그 방에 있으면 보인다
//  - 선택은 localStorage(jimusho.roomFilter)에 기억. 고른 적 없거나 방이 사라지면(삭제·목록에 없음) 로비로
//  - 방이 로비 하나뿐이면 고를 것이 없으므로 선택 칸을 숨기고 전체로 본다
//  - 위쪽 순수 함수는 DOM을 쓰지 않는다 (tests/room-filter.test.js)
import { t } from './i18n.js';
import { LOBBY_ID, liveRooms, roomName, roomOfAgent } from './room-ui.js';

// 방·동료 모양은 room-ui.js가 정한다
type Rooms = Parameters<typeof liveRooms>[0];
type Agent = Parameters<typeof roomOfAgent>[0] & { id: string; name?: string };
type Agents = Map<string, Agent> | Agent[] | null | undefined;
export type LogEntry = { roomId?: string | null; agentId?: string | null };
export type RoomFilter = ReturnType<typeof initRoomFilter>;

export const ALL = 'all';
export const STORAGE_KEY = 'jimusho.roomFilter';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const isLive = (id: string, rooms: Rooms) => liveRooms(rooms).some((r) => r.id === id);

// 실제로 거를 방: 살아 있는 방 id (고른 방이 없거나 사라졌으면 로비). 로비뿐이면 거를 것이 없으니 전체(ALL)
export function effectiveFilter(sel: string | null | undefined, rooms: Rooms): string {
  if (liveRooms(rooms).length < 2) return ALL;
  return sel && sel !== ALL && isLive(sel, rooms) ? sel : LOBBY_ID;
}
// 저장해 둔 선택을 전체로 되돌려야 하나: 방 목록을 받았는데(비어 있지 않음) 그 방이 없거나 삭제됨
//  (목록을 받기 전·방 기능 없는 서버에서는 지우지 않는다 → 연결되기 전에 선택을 잃지 않게)
export function isGone(sel: string | null | undefined, rooms: Rooms) {
  return !!sel && sel !== ALL && Array.isArray(rooms) && rooms.length > 0 && sel !== LOBBY_ID && !isLive(sel, rooms);
}

export const agentRoomId = (agent: Agent, rooms: Rooms): string => roomOfAgent(agent, rooms).id;
export const agentVisible = (agent: Agent, sel: string | null | undefined, rooms: Rooms) => effectiveFilter(sel, rooms) === ALL || agentRoomId(agent, rooms) === effectiveFilter(sel, rooms);
// agents: Map(id → agent) 또는 배열
export function logVisible(entry: LogEntry | null | undefined, sel: string | null | undefined, agents: Agents, rooms: Rooms) {
  const f = effectiveFilter(sel, rooms);
  if (f === ALL) return true;
  if (entry?.roomId === f) return true;
  const a = entry?.agentId && (agents instanceof Map ? agents.get(entry.agentId) : [...(agents || [])].find((x) => x.id === entry.agentId));
  return !!a && agentRoomId(a, rooms) === f;
}

// "선택한 동료만" 로그와 방 필터가 함께 걸려 선택한 동료가 거르는 방 밖이면 로그가 늘 비므로 안내한다 → null | { name, room }
export function logOutsideNote({ logAgent, agent, sel, rooms }: { logAgent: unknown; agent: Agent | null | undefined; sel: string | null | undefined; rooms: Rooms }) {
  if (!logAgent || !agent || agentVisible(agent, sel, rooms)) return null;
  const f = effectiveFilter(sel, rooms);
  return { name: agent.name, room: roomName(liveRooms(rooms).find((r) => r.id === f)) };
}

// 선택 칸 항목: 살아 있는 방(로비 먼저, 지도 순서). "전체"는 두지 않는다. 이름 옆 숫자는 지금 소속 인원
export function filterOptions(rooms: Rooms, agents: Agents = []) {
  const list = [...(agents instanceof Map ? agents.values() : agents || [])];
  const count = (id: string) => list.filter((a) => agentRoomId(a, rooms) === id).length;
  return liveRooms(rooms).map((r) => ({ value: r.id, label: `${roomName(r)} (${count(r.id)})` }));
}

export function readFilter(storage: Pick<Storage, 'getItem'> | null | undefined): string {
  try { const v: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) as string); return typeof v === 'string' && v ? v : ALL; } catch { return ALL; }
}
export function writeFilter(storage: Pick<Storage, 'setItem'> | null | undefined, v: string) {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(v)); } catch {}
}

const safeStorage = () => { try { return globalThis.localStorage; } catch { return null; } };

/**
 * 화면 연결. app.js가 한 번 부른다.
 *   el: 선택 칸을 넣을 자리(퀘스트 바). onChange: 전장·로그를 다시 그린다 (renderAll 안에서 부르지 않는다)
 *   getMarks: { roomId: '📜❗ 📜▤' } — 방 이름 뒤에 붙일 퀘스트 표시(기획서 6.1). 없으면 붙이지 않는다
 */
export function initRoomFilter({ el, getRooms, getAgents, onChange, storage = safeStorage(), getMarks = () => ({}) }: {
  el: HTMLElement; getRooms: () => Rooms; getAgents: () => Map<string, Agent>; onChange: () => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null; getMarks?: () => Record<string, string> | null | undefined;
}) {
  let sel = readFilter(storage);
  let shownHTML: string | null = null, drawn: string | null = null; // drawn: 전장·로그를 마지막으로 그린 기준 (거르는 방 + 그 방 소속)
  el.innerHTML = `<label class="room-filter"><span class="room-filter-label"></span><select class="room-filter-select"></select></label>`;
  const label = el.querySelector('.room-filter-label')!, select = el.querySelector('select')!;
  const stamp = () => {
    const rooms = getRooms(), f = effectiveFilter(sel, rooms);
    return f === ALL ? ALL : `${f}|${[...getAgents().values()].map((a) => `${a.id}:${agentRoomId(a, rooms)}`).join(',')}`;
  };
  function choose(v: string | null | undefined) {
    sel = v || ALL;
    writeFilter(storage, sel);
    drawn = stamp();
    el.classList.toggle('on', drawn !== ALL);
    onChange();
  }
  select.addEventListener('change', () => choose(select.value));

  // 방 목록·이름·인원·언어가 바뀌면 선택 칸을 다시 채운다. 거르는 중에 동료가 방을 옮기면 로그도 다시 거른다
  function refresh() {
    const rooms = getRooms(), agents = getAgents();
    if (isGone(sel, rooms)) { sel = LOBBY_ID; writeFilter(storage, sel); }
    const f = effectiveFilter(sel, rooms);
    const many = liveRooms(rooms).length > 1;
    el.hidden = !many;
    label.textContent = t('filter.label');
    select.setAttribute('aria-label', t('filter.aria'));
    let marks: Record<string, string> = {};
    try { marks = getMarks() || {}; } catch { marks = {}; } // 퀘스트 표시가 실패해도 방 필터는 그대로
    const html = filterOptions(rooms, agents).map((o) => `<option value="${esc(o.value)}">${esc(o.label)}${marks[o.value] ? ` ${esc(marks[o.value])}` : ''}</option>`).join('');
    if (html !== shownHTML) { select.innerHTML = html; shownHTML = html; }
    if (select.value !== f) select.value = f;
    el.classList.toggle('on', f !== ALL);
    // 방이 사라져 전체로 돌아갔거나, 거르는 중에 소속이 바뀌었으면 다시 그린다 (renderAll 안이므로 다음 틱에)
    const s = stamp();
    if (drawn !== null && s !== drawn) queueMicrotask(onChange);
    drawn = s;
  }

  return {
    refresh,
    // 바깥(지도의 방 카드 더블클릭)에서 방을 고른다. 없는(지워진) 방이면 무시하고 false
    select(roomId: string): boolean {
      if (roomId !== ALL && isGone(roomId, getRooms())) return false;
      choose(roomId);
      const f = effectiveFilter(sel, getRooms());
      if (select.value !== f) select.value = f;
      return true;
    },
    // 동료가 있는 방으로 이동 (헤더 "확인 필요"로 동료를 고를 때). 이미 그 방을 보고 있으면 그대로 두고 false
    showAgent(agent: Agent | null | undefined): boolean {
      if (!agent) return false;
      const rooms = getRooms(), to = agentRoomId(agent, rooms);
      if (effectiveFilter(to, rooms) === ALL || effectiveFilter(sel, rooms) === to) return false; // 로비뿐이면 고를 방이 없다
      return this.select(to);
    },
    value: () => effectiveFilter(sel, getRooms()),
    agentVisible: (a: Agent) => agentVisible(a, sel, getRooms()),
    logVisible: (e: LogEntry | null | undefined) => logVisible(e, sel, getAgents(), getRooms()),
    logOutsideNote: (logAgent: unknown, agent: Agent | null | undefined) => logOutsideNote({ logAgent, agent, sel, rooms: getRooms() }),
  };
}
