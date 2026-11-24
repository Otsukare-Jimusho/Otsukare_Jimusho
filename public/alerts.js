// 알림 집계 · `확인 필요` 순환 대상 (기획서 6.1, AC9c). 순수 함수 — DOM·전역 상태·i18n을 쓰지 않는다(node 테스트 가능).
//  app.js(상단 숫자·#btn-waiting·결과 검토 모달·방 필터 배지)와 map.js(방 카드 배지)가 같은 결과를 쓴다.
//  옛 서버(snapshot에 boards·quests 없음)에서도 그대로 동작해야 한다: 빠진 인자는 빈 값으로 본다.
//
// export
//  countAlerts({ agents, boards, quests, doneTasks, rooms }) → { needsYou, review, byRoom, reviewTasks, reviewQuests }
//    agents    : 동료 목록(배열 · Map · 이터러블). 화면 정규화(normalizeAgent)를 거친 값. { id, roomId?, status, ... }
//    boards    : PublicBoard[] (server/boards.js 맨 위 주석, 기획서 11.13) | undefined
//    quests    : PublicQuest[] (contracts 1.3) | undefined
//    doneTasks : 기존 완료 과업 목록({ id, agentId, result, ... }) | undefined
//    rooms     : 방 목록(삭제된 방 포함 가능) | undefined
//    반환
//      needsYou : 상단 `확인 필요` = 승인 대기 동료 + blocked 퀘스트(boardWaiting 제외, 퀘스트당 1)
//                 + 게시판 확인 대기(waiting)·정지(down, 사용자 정지 제외, 게시판당 1)
//      review   : 상단 `결과 검토` = reviewing 퀘스트(퀘스트당 1) + reviewTasks.length
//      reviewTasks  : 낱장으로 보일 review 과업 — 퀘스트 밖 과업 + 종료(cancelled·failed·done) 퀘스트의 남은 하위 과업.
//                     활성 퀘스트(posted~reviewing)의 하위 과업은 뺀다
//      reviewQuests : [{ quest, tasks }] reviewing 퀘스트와 그 하위 review 과업(결과 검토 모달에서 한 장으로 접는다)
//      byRoom   : { [roomId]: { questBlocked, questReview, questWarn, boardAlert, boardStopped } }
//                 questBlocked: blocked 퀘스트 수(boardWaiting 포함 — 방 필터 📜❗는 사유를 가리지 않는다)
//                 questReview : reviewing 퀘스트 수 → 📜▤
//                 questWarn   : 카드 ❗(blocked가 아닌 활성 퀘스트에 memberOffline·memberPaused warning이 있음) 수 → 📜❗
//                 boardAlert  : 게시판 확인 대기 또는 정지(사용자 정지 제외) → 길드 ❗, 📜🔴
//                 boardStopped: 사용자 정지(down·user) → 📜🔴 (숫자에는 넣지 않는다)
//                 알림이 하나도 없는 방은 키가 없다.
//    오류: 던지지 않는다. 모양이 이상한 항목은 건너뛴다.
//
//  cycleTargets(state) → [{ kind: 'agent'|'quest'|'board', id, roomId }]
//    state: { agents, boards, quests, rooms } (countAlerts와 같은 모양)
//    대상: 승인 대기 동료 · blocked 퀘스트(boardWaiting 제외) · 게시판 확인 대기·정지(사용자 정지 제외) — needsYou와 같은 기준
//    순서: 방 순서(로비 먼저, 그다음 order) → 같은 방 안에서 동료 → 퀘스트(게시 순) → 게시판. 모르는 방은 맨 뒤.
//    id: 동료 id / 퀘스트 id / 게시판은 roomId
//  nextTarget(targets, current) → target | null
//    current({ kind, id } | null)의 다음 항목(끝이면 처음으로). current가 목록에 없으면 첫 항목.
//
//  boardCounts(board) → { alert: boolean, stopped: boolean }   (게시판 1개 판정. 길드 오브젝트 ❗에 쓴다)
//  ACTIVE_QUEST: 활성 퀘스트 상태 Set (posted·planning·in_progress·blocked·reviewing)

export const LOBBY_ID = 'lobby';
export const ACTIVE_QUEST = new Set(['posted', 'planning', 'in_progress', 'blocked', 'reviewing']);

const list = (v) => {
  if (!v) return [];
  if (Array.isArray(v)) return v.filter(Boolean);
  if (v instanceof Map) return [...v.values()].filter(Boolean);
  try { return typeof v[Symbol.iterator] === 'function' ? [...v].filter(Boolean) : []; } catch { return []; }
};
const isObj = (v) => !!v && typeof v === 'object';

// 방 순서 · 소속 (public/map.js liveRooms·roomIdOf와 같은 규칙. map.js가 이 파일을 import할 수 있게 여기서는 따로 둔다)
function roomOrder(rooms) {
  const live = list(rooms).filter((r) => isObj(r) && r.id && !r.deletedAt);
  live.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
  const ids = live.map((r) => r.id);
  if (!ids.includes(LOBBY_ID)) ids.unshift(LOBBY_ID);
  return ids;
}
function agentRoom(agent, liveIds) {
  const id = agent?.roomId;
  return id && liveIds.includes(id) ? id : LOBBY_ID;
}

export function boardCounts(board) {
  if (!isObj(board)) return { alert: false, stopped: false };
  if (board.status === 'waiting') return { alert: true, stopped: false };
  if (board.status === 'down') return board.downReason === 'user' ? { alert: false, stopped: true } : { alert: true, stopped: false };
  return { alert: false, stopped: false };
}
const questNeedsYou = (q) => q.status === 'blocked' && q.blockedReason !== 'boardWaiting';
// 카드 ❗ (PM 결정: warnings = [{ kind: 'memberOffline'|'memberPaused'|'memberWaiting', agentId, name }]).
//  memberWaiting(승인 대기)은 동료 쪽 집계로 이미 세므로 방 필터 📜❗에 넣지 않는다(같은 행동 한 번만)
const hasWarn = (q) => Array.isArray(q.warnings) && q.warnings.some((w) => isObj(w) && w.kind !== 'memberWaiting');

export function countAlerts({ agents, boards, quests, doneTasks, rooms } = {}) {
  const out = { needsYou: 0, review: 0, byRoom: {}, reviewTasks: [], reviewQuests: [] };
  try {
    const room = (id) => (out.byRoom[id] ||= { questBlocked: 0, questReview: 0, questWarn: 0, boardAlert: false, boardStopped: false });
    const agentList = list(agents).filter((a) => isObj(a) && a.id);
    const agentIds = new Set(agentList.map((a) => a.id));
    out.needsYou += agentList.filter((a) => a.status === 'waiting').length;

    // 하위 과업 → 퀘스트 (taskId 기준)
    const questList = list(quests).filter((q) => isObj(q) && q.id);
    const questOfTask = new Map();
    for (const q of questList) {
      for (const s of list(q.subs)) if (isObj(s) && s.taskId) questOfTask.set(s.taskId, q);
      if (!q.roomId) continue;
      if (q.status === 'blocked') {
        room(q.roomId).questBlocked++;
        if (questNeedsYou(q)) out.needsYou++;
      } else if (q.status === 'reviewing') {
        room(q.roomId).questReview++;
      } else if (ACTIVE_QUEST.has(q.status) && hasWarn(q)) {
        room(q.roomId).questWarn++;
      }
    }
    const reviewing = new Map(); // questId → { quest, tasks }
    for (const q of questList) if (q.status === 'reviewing') reviewing.set(q.id, { quest: q, tasks: [] });

    for (const d of list(doneTasks)) {
      if (!isObj(d) || d.result !== 'review' || !agentIds.has(d.agentId)) continue;
      const q = questOfTask.get(d.id);
      if (q && ACTIVE_QUEST.has(q.status)) { reviewing.get(q.id)?.tasks.push(d); continue; } // 활성 퀘스트 하위: 세지 않음
      out.reviewTasks.push(d);
    }
    out.reviewQuests = [...reviewing.values()];
    out.review = out.reviewQuests.length + out.reviewTasks.length;

    for (const b of list(boards)) {
      if (!isObj(b) || !b.roomId) continue;
      const c = boardCounts(b);
      if (c.alert) { out.needsYou++; room(b.roomId).boardAlert = true; }
      if (c.stopped) room(b.roomId).boardStopped = true;
    }
  } catch { /* 모양이 이상해도 화면은 멈추지 않는다 — 여기까지 센 값 */ }
  return out;
}

export function cycleTargets({ agents, boards, quests, rooms } = {}) {
  try {
    const order = roomOrder(rooms);
    const byRoom = new Map(order.map((id) => [id, { agent: [], quest: [], board: [] }]));
    const slot = (id) => {
      if (!byRoom.has(id)) byRoom.set(id, { agent: [], quest: [], board: [] }); // 모르는 방: Map 순서상 맨 뒤
      return byRoom.get(id);
    };
    for (const a of list(agents)) {
      if (isObj(a) && a.id && a.status === 'waiting') slot(agentRoom(a, order)).agent.push({ kind: 'agent', id: a.id, roomId: agentRoom(a, order) });
    }
    const qs = list(quests).filter((q) => isObj(q) && q.id && q.roomId && questNeedsYou(q));
    qs.sort((x, y) => (x.createdAt ?? 0) - (y.createdAt ?? 0));
    for (const q of qs) slot(q.roomId).quest.push({ kind: 'quest', id: q.id, roomId: q.roomId });
    for (const b of list(boards)) {
      if (isObj(b) && b.roomId && boardCounts(b).alert) slot(b.roomId).board.push({ kind: 'board', id: b.roomId, roomId: b.roomId });
    }
    return [...byRoom.values()].flatMap((g) => [...g.agent, ...g.quest, ...g.board]);
  } catch { return []; }
}

export function nextTarget(targets, current) {
  if (!Array.isArray(targets) || !targets.length) return null;
  const i = current ? targets.findIndex((x) => x.kind === current.kind && x.id === current.id) : -1;
  return targets[(i + 1) % targets.length];
}
