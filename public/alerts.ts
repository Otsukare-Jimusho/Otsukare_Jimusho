// 알림 집계 · `확인 필요` 순환 대상 (기획서 6.1, AC9c). 순수 함수 — DOM·전역 상태·i18n을 쓰지 않는다(node 테스트 가능).
//  app.js(상단 숫자·#btn-waiting·결과 검토 모달)가 쓴다.
//
// export
//  countAlerts({ agents, doneTasks }) → { needsYou, review, reviewTasks }
//    agents    : 동료 목록(배열 · Map · 이터러블). 화면 정규화(normalizeAgent)를 거친 값. { id, roomId?, status, ... }
//    doneTasks : 기존 완료 과업 목록({ id, agentId, result, ... }) | undefined
//    반환
//      needsYou    : 상단 `확인 필요` = 승인 대기 동료 수
//      review      : 상단 `결과 검토` = reviewTasks.length
//      reviewTasks : 지금 있는 동료의 review 과업
//    오류: 던지지 않는다. 모양이 이상한 항목은 건너뛴다.
//
//  cycleTargets(state) → [{ kind: 'agent', id, roomId }]
//    state: { agents, rooms }
//    대상: 승인 대기 동료 — needsYou와 같은 기준
//    순서: 방 순서(로비 먼저, 그다음 order) → 같은 방 안에서 동료. 모르는 방은 맨 뒤.
//  nextTarget(targets, current) → target | null
//    current({ kind, id } | null)의 다음 항목(끝이면 처음으로). current가 목록에 없으면 첫 항목.

export const LOBBY_ID = 'lobby';

// 여기서 읽는 필드만 적은 모양 (서버 snapshot에서 오므로 모두 선택). 실제 값은 isObj로 거른 뒤 쓴다
export type AlertAgent = { id?: string; roomId?: string | null; status?: string };
export type AlertTask = { id?: string; agentId?: string; result?: string };
export type AlertRoom = { id?: string; deletedAt?: unknown; order?: number };
export type AlertInput = { agents?: unknown; doneTasks?: unknown; rooms?: unknown };
export type AlertCounts = { needsYou: number; review: number; reviewTasks: AlertTask[] };
export type Target = { kind: 'agent'; id: string; roomId: string };

// 배열 · Map · 이터러블 → 배열 (항목 모양은 부르는 쪽이 isObj로 확인한다)
const list = <T = unknown>(v: unknown): T[] => {
  if (!v) return [];
  if (Array.isArray(v)) return v.filter(Boolean);
  if (v instanceof Map) return [...v.values()].filter(Boolean);
  try { return typeof (v as Iterable<T>)[Symbol.iterator] === 'function' ? [...(v as Iterable<T>)].filter(Boolean) : []; } catch { return []; }
};
const isObj = (v: unknown): v is object => !!v && typeof v === 'object';

// 방 순서 · 소속 (public/map.js liveRooms·roomIdOf와 같은 규칙. map.js가 이 파일을 import할 수 있게 여기서는 따로 둔다)
function roomOrder(rooms: unknown): string[] {
  const live = list<AlertRoom>(rooms).filter((r): r is AlertRoom & { id: string } => isObj(r) && !!r.id && !r.deletedAt);
  live.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
  const ids = live.map((r) => r.id);
  if (!ids.includes(LOBBY_ID)) ids.unshift(LOBBY_ID);
  return ids;
}
function agentRoom(agent: AlertAgent | undefined, liveIds: string[]): string {
  const id = agent?.roomId;
  return id && liveIds.includes(id) ? id : LOBBY_ID;
}

export function countAlerts({ agents, doneTasks }: AlertInput = {}): AlertCounts {
  const out: AlertCounts = { needsYou: 0, review: 0, reviewTasks: [] };
  try {
    const agentList = list<AlertAgent>(agents).filter((a) => isObj(a) && a.id);
    const agentIds = new Set(agentList.map((a) => a.id));
    out.needsYou += agentList.filter((a) => a.status === 'waiting').length;
    for (const d of list<AlertTask>(doneTasks)) {
      if (!isObj(d) || d.result !== 'review' || !agentIds.has(d.agentId)) continue;
      out.reviewTasks.push(d);
    }
    out.review = out.reviewTasks.length;
  } catch { /* 모양이 이상해도 화면은 멈추지 않는다 — 여기까지 센 값 */ }
  return out;
}

export function cycleTargets({ agents, rooms }: AlertInput = {}): Target[] {
  try {
    const order = roomOrder(rooms);
    const byRoom = new Map<string, Target[]>(order.map((id) => [id, []]));
    const slot = (id: string): Target[] => {
      if (!byRoom.has(id)) byRoom.set(id, []); // 모르는 방: Map 순서상 맨 뒤
      return byRoom.get(id)!;
    };
    for (const a of list<AlertAgent>(agents)) {
      if (isObj(a) && a.id && a.status === 'waiting') slot(agentRoom(a, order)).push({ kind: 'agent', id: a.id, roomId: agentRoom(a, order) });
    }
    return [...byRoom.values()].flat();
  } catch { return []; }
}

export function nextTarget(targets: unknown, current?: { kind: string; id: string } | null): Target | null {
  if (!Array.isArray(targets) || !targets.length) return null;
  const i = current ? (targets as Target[]).findIndex((x) => x.kind === current.kind && x.id === current.id) : -1;
  return targets[(i + 1) % targets.length];
}
