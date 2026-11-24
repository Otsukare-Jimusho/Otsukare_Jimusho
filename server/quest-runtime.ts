// 퀘스트가 동료 런타임에 끼어드는 판정 함수 (기획서 11.1 #11·#12, 11.7, 11.19, 부록 A-12, 담당 dev6)
// index.js를 import하지 않는다. 판정만 하고, 실제 큐 조작·PTY 쓰기는 index.js(dev4)가 effects대로 한다.
// PM 결정(decisions.md): D-Z1·Z14.
//
// ───────────────────────── export ─────────────────────────
// pickQueueIndex(agent, rt) → number
//     flushQueue가 꺼낼 큐 인덱스. -1이면 꺼내지 않는다(11.1 #12).
//     rt.cancelSub가 있으면 -1(취소 중단 대기 — Esc가 다음 의뢰에 닿지 않게, AC10b-02).
//     rt.questOnly면 첫 questRef 항목(없으면 -1, AC19-03). 그 밖엔 큐가 있으면 0. 큐 순서는 바꾸지 않는다(findIndex+splice).
// cancelMatch(agent, rt) → null | { match: boolean, subId, taskId }
//     endInterrupted·is_interrupt·정리 타이머 시점의 11.7 판정. rt.cancelSub가 없으면 null.
//     match = agent.currentTask?.id === rt.cancelSub.taskId. true면 index.js는 pauseQueue를 건너뛰고
//     cancelled(quest)로 바꾼 뒤 flushQueue. false면 플래그만 지운다(AC10b-03: Esc가 늦어 다음 과업이면 그 과업은 계속).
// onMembershipChange(agentIds, before, after, store, ctx) → { events, effects }
//     11.1 #11 / E2 / AC13e / AC19-19. moveAgent·fireAgent·deleteRoom·restoreRoom·purge가 사건 전후로 부른다.
//     before/after: Map<agentId, roomId | null> (roomIdOf 기준. after가 null·없음 = 해고·영구 삭제).
//     ctx = { agent(id), scheduled?(agentId), roomMembers?(roomId), cause: 'move'|'fire'|'deleteRoom'|'restore'|'purge', roomId? }
//     - cause 'deleteRoom': store.roomDeleted(ctx.roomId) 한 번(활성 퀘스트 cancelled(roomDeleted), 미시작 sub cancelled(quest) +
//       dequeue, D-Z14). 그 방에서 나간 동료는 따로 dropMember하지 않는다.
//     - 그 밖: roomId가 바뀐 동료마다 store.dropMember(agentId, 이전 방, move·restore → 'moved' | fire·purge → 'fired').
//       저장소가 참여자에서 빼고 미시작 sub를 dequeue + cancelled로 만든다. 진행 중 sub는 끝까지 둔다
//       (해고면 PTY가 끝나 observe가 failed(interrupted)).
//     - 영향받은 퀘스트마다 roster.changed(human — 사용자 행동, D-Z12 참여자 변경)를 저장소가 안 만들었으면 넣고,
//       syncBlocked로 noAdventurer 등을 다시 판정한다(E1: 진행 중 sub가 있으면 끝난 뒤).
// summonAllowed(agent, quest) → boolean
//     11.19 출근 조건: quest.participants에 있고, !agent.dismissedByUser, !agent.queuePaused.
// heldPersonal(agent, rt) → number
//     rt.questOnly일 때 큐의 개인 의뢰(questRef 없음) 수. 아니면 0. 공개 필드 heldPersonal(dev4).
// QUEST_IDLE_MS = 10분 (env JIMUSHO_QUEST_IDLE_MS로 줄인다 — questIdleMs(env))
// questOnlyIdleDue(agent, rt, now, idleMs = QUEST_IDLE_MS) → boolean
//     A-12 유휴 퇴근: rt.questOnly이고 큐·현재 과업에 퀘스트 항목이 없고 쉬는 중(idle, 과업 없음)이 idleMs 이어지면 true.
//     쉬기 시작한 시각을 rt.questIdleSince에 기록·해제한다(rt는 저장하지 않는 런타임 값). true면 index.js가
//     rt.dismissed=true로 퇴근시키되 dismissedByUser는 기록하지 않는다(agent.offlineReason='idle').
//
// ───────── 읽는 필드 ─────────
//   agent: id, status, queue[] ({ id, text, questRef? }), queuePaused, dismissedByUser, currentTask { id, questRef? }
//   rt(runtime): questOnly, cancelSub { subId, taskId }, questIdleSince
//   quest: participants[], status, subs[]

import { syncBlocked } from './quest-observe.js';
import type { Acc, Fx, ObsAgent, ObsQuest, ObsStore, DeriveCtx } from './quest-observe.js';

// rt(runtime): 저장하지 않는 동료별 런타임 값 (index.js)
export type QuestRuntime = { questOnly?: boolean; cancelSub?: { subId?: string; taskId?: string | null } | null; questIdleSince?: number };
type MaybeAgent = ObsAgent | null | undefined;
type MaybeRt = QuestRuntime | null | undefined;
// roomIdOf 기준 소속: Map 또는 { agentId: roomId } 객체. null·없음 = 해고·영구 삭제
export type RoomMap = Map<string, string | null | undefined> | Record<string, string | null | undefined> | null | undefined;
export type MemberStore = Pick<ObsStore, 'get' | 'block' | 'unblock' | 'failCounts' | 'activeByRoom'> & {
  roomDeleted(roomId: string): Fx | null | undefined;
  dropMember(agentId: string, roomId: string, cancelReason: string): Fx | null | undefined;
};
export type MembershipCtx = DeriveCtx & { cause?: string; roomId?: string | null };

const EMPTY = (): Acc => ({ events: [], effects: [] });

export const QUEST_IDLE_MS = 10 * 60 * 1000;
export const questIdleMs = (env: Record<string, string | undefined> = {}) => {
  const n = Number(env.JIMUSHO_QUEST_IDLE_MS);
  return Number.isFinite(n) && n > 0 ? n : QUEST_IDLE_MS;
};

export function pickQueueIndex(agent: MaybeAgent, rt: MaybeRt) {
  const q = agent?.queue;
  if (!q?.length) return -1;
  if (rt?.cancelSub) return -1;
  if (rt?.questOnly) return q.findIndex((it) => !!it?.questRef);
  return 0;
}

export function cancelMatch(agent: MaybeAgent, rt: MaybeRt) {
  const c = rt?.cancelSub;
  if (!c) return null;
  return { match: !!c.taskId && agent?.currentTask?.id === c.taskId, subId: c.subId, taskId: c.taskId };
}

export function summonAllowed(agent: MaybeAgent, quest: Pick<ObsQuest, 'participants'> | null | undefined) {
  if (!agent || !quest) return false;
  return (quest.participants || []).includes(agent.id) && !agent.dismissedByUser && !agent.queuePaused;
}

export function heldPersonal(agent: MaybeAgent, rt: MaybeRt) {
  if (!rt?.questOnly) return 0;
  return (agent?.queue || []).filter((it) => !it?.questRef).length;
}

export function questOnlyIdleDue(agent: MaybeAgent, rt: MaybeRt, now: number, idleMs = QUEST_IDLE_MS) {
  if (!rt) return false;
  const questWork = !!agent?.currentTask || (agent?.queue || []).some((it) => !!it?.questRef);
  if (!rt.questOnly || questWork || agent?.status !== 'idle') {
    delete rt.questIdleSince;
    return false;
  }
  rt.questIdleSince ??= now;
  return now - rt.questIdleSince >= idleMs;
}

const REASON: Record<string, string> = { move: 'moved', restore: 'moved', fire: 'fired', purge: 'fired' };

export function onMembershipChange(agentIds: Iterable<string> | null | undefined, before: RoomMap, after: RoomMap, store: MemberStore | null | undefined, ctx: MembershipCtx = {}) {
  const acc = EMPTY();
  if (!store) return acc;
  const add = (r: Fx | null | undefined) => {
    if (!r) return;
    if (Array.isArray(r.events)) acc.events.push(...r.events);
    if (Array.isArray(r.effects)) acc.effects.push(...r.effects);
  };
  const get = (m: RoomMap, id: string) => ((m as Map<string, string | null | undefined> | null | undefined)?.get
    ? (m as Map<string, string | null | undefined>).get(id) : (m as Record<string, string | null | undefined> | null | undefined)?.[id]) ?? null;
  const touched = new Map<string, string>(); // questId → roomId

  if (ctx.cause === 'deleteRoom') {
    const roomId = ctx.roomId ?? null;
    if (roomId) add(store.roomDeleted(roomId));
    return acc; // 그 방 퀘스트는 전부 cancelled — 판정할 것이 없다
  }
  const reason = REASON[ctx.cause as string] || 'moved';
  for (const id of agentIds || []) {
    const from = get(before, id);
    const to = get(after, id);
    if (from === to || from == null) continue;
    for (const q of store.activeByRoom?.(from) || []) {
      if ((q.participants || []).includes(id) || (q.subs || []).some((s) => s.agentId === id)) touched.set(q.id, from);
    }
    add(store.dropMember(id, from, reason));
  }
  for (const [questId, roomId] of touched) {
    if (!acc.events.some((e) => e.type === 'roster.changed' && e.questId === questId)) {
      acc.events.push({ type: 'roster.changed', origin: 'human', roomId, questId });
    }
    const q = store.get(questId);
    if (q) add(syncBlocked(q, store, { agent: ctx.agent, scheduled: ctx.scheduled, roomMembers: ctx.roomMembers }));
    if (!acc.effects.some((f) => f.t === 'broadcastQuest' && f.questId === questId)) acc.effects.push({ t: 'broadcastQuest', questId });
  }
  return acc;
}
