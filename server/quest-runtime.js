// 퀘스트가 동료 런타임에 끼어드는 판정 함수 (기획서 11.1 #11·#12, 11.7, 11.19, 부록 A-12, 담당 dev6)
// index.js를 import하지 않는다. 판정만 하고, 실제 큐 조작·PTY 쓰기는 index.js(dev4)가 effects대로 한다.
// W0 뼈대: 시그니처만 확정한다. pickQueueIndex는 지금 동작(맨 앞 항목)과 같은 값을 돌려준다. 본 구현은 W1.
//
// ───────────────────────── export ─────────────────────────
// pickQueueIndex(agent, rt) → number
//     flushQueue가 꺼낼 큐 인덱스. -1이면 꺼내지 않는다(11.1 #12).
//     rt.cancelSub가 있으면 -1(취소 중단 대기 — Esc가 다음 의뢰에 닿지 않게).
//     rt.questOnly면 첫 questRef 항목(없으면 -1). 그 밖엔 큐가 있으면 0. 큐 순서는 바꾸지 않는다(findIndex+splice).
// cancelMatch(agent, rt) → null | { match: boolean, subId }
//     endInterrupted·is_interrupt·정리 타이머 시점의 11.7 판정. rt.cancelSub가 없으면 null.
//     match = agent.currentTask?.id === rt.cancelSub.taskId. true면 index.js는 pauseQueue를 건너뛰고
//     cancelled(quest)로 바꾼 뒤 flushQueue. false면 플래그만 지운다.
// onMembershipChange(agentIds, before, after, store, ctx) → { events, effects }
//     11.1 #11 / E2 / AC13e. moveAgent·fireAgent·deleteRoom·restoreRoom·purge가 사건 전후로 부른다.
//     before/after: Map<agentId, roomId | null> (roomIdOf 기준. after가 null = 해고·영구 삭제).
//     roomId가 바뀐 동료만: 이전 방 활성 퀘스트 participants에서 빼고, 미시작 sub(dispatchedAt 없음)는
//     effects { t:'dequeue', agentId, subId } + store.subTerminal(cancelled, moved|fired),
//     퀘스트마다 이벤트 roster.changed(system). 진행 중 sub는 건드리지 않는다(해고면 PTY 종료 → observe가 failed(interrupted)).
//     ctx = { agent(id), cause: 'move'|'fire'|'deleteRoom'|'restore'|'purge' }
//     cancelReason: move·restore → moved, fire·purge → fired, deleteRoom → quest(D-Z14, 퀘스트도 cancelled(roomDeleted))
// summonAllowed(agent, quest) → boolean
//     11.19 출근 조건: quest.participants에 있고, !agent.dismissedByUser, !agent.queuePaused.
// heldPersonal(agent, rt) → number
//     rt.questOnly일 때 큐의 개인 의뢰(questRef 없음) 수. 아니면 0. 공개 필드 heldPersonal(dev4).
// QUEST_IDLE_MS = 10분 (env JIMUSHO_QUEST_IDLE_MS로 줄임)
// questOnlyIdleDue(agent, rt, now, idleMs = QUEST_IDLE_MS) → boolean
//     A-12 유휴 퇴근: rt.questOnly이고 큐에 questRef 항목이 없고 쉬는 중(idle)이 idleMs 이어지면 true.
//     쉬기 시작한 시각을 rt.questIdleSince에 기록·해제한다(rt는 저장하지 않는 런타임 값). true면 index.js가
//     rt.dismissed=true로 퇴근시키되 dismissedByUser는 기록하지 않는다.
//
// ───────── 읽는 필드 ─────────
//   agent: id, status, queue[] ({ id, text, questRef? }), queuePaused, dismissedByUser, currentTask { id }
//   rt(runtime): questOnly, cancelSub { subId, taskId }, questIdleSince
//   quest: participants[], status, subs[] (Sub: id, agentId, status, dispatchedAt, round)

const EMPTY = () => ({ events: [], effects: [] });

export const QUEST_IDLE_MS = 10 * 60 * 1000;

export function pickQueueIndex(agent, _rt) { return agent?.queue?.length ? 0 : -1; }
export function cancelMatch(_agent, _rt) { return null; }
export function onMembershipChange(_agentIds, _before, _after, _store, _ctx) { return EMPTY(); }
export function summonAllowed(_agent, _quest) { return false; }
export function heldPersonal(_agent, _rt) { return 0; }
export function questOnlyIdleDue(_agent, _rt, _now, _idleMs = QUEST_IDLE_MS) { return false; }
