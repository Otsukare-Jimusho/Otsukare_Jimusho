// dev6 단위 테스트용 가짜 퀘스트 저장소·동료 (dev2 quests.js 계약의 서버 전이 부분만, dev6과 합의한 의미대로)
//  - block: 이미 blocked면 아무것도 안 함(D-Z7), blockedFrom은 늘 blocked가 아닌 상태
//  - unblock: 지금 사유일 때만. ① budgetExhausted(q.budgetOut) ② hooks.deriveBlocked(q) 재판정(D-Z7·Z20)
//  - subTerminal: 퀘스트가 cancelled면 보고·파일만 저장(R2-3-09). 실패 횟수 (round, planKey) 저장(D-Z2)
// 테스트 파일이 아니다(이름이 *.test.js가 아님).
import { makeStoreHooks, NO_ATTEMPT_CODES } from '../server/quest-observe.js';

export function makeAgent(id, over = {}) {
  return { id, name: id.toUpperCase(), roomId: 'r1', status: 'idle', waitingKind: null, queue: [], queuePaused: null, dismissedByUser: undefined, currentTask: null, ...over };
}

export function makeWorld(agentList = [], { scheduledIds = [] } = {}) {
  const agents = new Map(agentList.map((a) => [a.id, a]));
  const scheduled = new Set(scheduledIds);
  return { agents, scheduled, agent: (id) => agents.get(id), isScheduled: (id) => scheduled.has(id) };
}

let seq = 0;
export function makeSub(over = {}) {
  seq++;
  return { id: over.id || `s_${seq}`, round: 1, planKey: 'k1', agentId: 'a', status: 'queued', nonce: 'n_0000000' + (seq % 10), dispatchedAt: null, taskId: null, taskRev: 0, failCode: null, cancelReason: null, ...over };
}

export function makeQuest(over = {}) {
  return {
    id: over.id || 'q_1', roomId: 'r1', status: 'in_progress', blockedReason: null, blockedFrom: null, blockedInfo: null,
    round: 1, participants: ['a'], planningAt: null, suggestJobs: [],
    plan: { items: [{ key: 'k1', deps: [] }], approved: true, rev: 1 }, subs: [], ...over,
  };
}

export function makeStore(quests = [], world = makeWorld()) {
  const byId = new Map(quests.map((q) => [q.id, q]));
  const calls = [];
  const fails = new Map(); // questId:round:planKey → { attempts, total }
  const outbox = new Map();
  const ok = (extra = {}) => ({ ok: true, events: [], effects: [], ...extra });
  const hooks = makeStoreHooks({ agent: world.agent, scheduled: world.isScheduled, failCounts: (id, k) => store.failCounts(id, k) });
  const fkey = (q, k) => `${q.id}:${q.round}:${k}`;
  const store = {
    calls, hooks,
    get: (id) => byId.get(id) || null,
    add: (q) => byId.set(q.id, q),
    findSub(subId) {
      for (const q of byId.values()) { const s = q.subs.find((x) => x.id === subId); if (s) return { quest: q, sub: s }; }
      return null;
    },
    activeByRoom: (roomId) => [...byId.values()].filter((q) => q.roomId === roomId && !['done', 'cancelled', 'failed'].includes(q.status)),
    publicList: () => [...byId.values()].map((q) => ({ id: q.id })),
    outboxOf: (roomId) => { if (!outbox.has(roomId)) outbox.set(roomId, []); return outbox.get(roomId); },
    linkTask(subId, t) { calls.push(['linkTask', subId, t]); const f = store.findSub(subId); if (f) f.sub.taskId = t.taskId; return ok(); },
    subTerminal(subId, patch) {
      calls.push(['subTerminal', subId, patch]);
      const f = store.findSub(subId);
      if (!f) return { ok: false, events: [], effects: [] };
      const { quest: q, sub: s } = f;
      if (patch.summary != null) s.summary = patch.summary;
      if (patch.files != null) s.files = patch.files;
      if (patch.taskId != null) s.taskId = patch.taskId;
      if (q.status === 'cancelled') { if (s.status === 'queued') { s.status = 'cancelled'; s.cancelReason = 'quest'; } return ok(); }
      s.status = patch.status;
      if (patch.taskRev != null) s.taskRev = patch.taskRev;
      if (patch.cancelReason) s.cancelReason = patch.cancelReason;
      if (patch.status === 'failed') {
        s.failCode = patch.failCode;
        if (s.round === q.round) {
          const c = fails.get(fkey(q, s.planKey)) || { attempts: 0, total: 0 };
          c.total++;
          if (!NO_ATTEMPT_CODES.has(patch.failCode)) c.attempts++;
          fails.set(fkey(q, s.planKey), c);
        }
      }
      return ok();
    },
    failCounts: (id, k) => { const q = byId.get(id); return (q && fails.get(fkey(q, k))) || { attempts: 0, total: 0 }; },
    resetFails: (q, k) => fails.delete(fkey(q, k)),
    block(id, reason, info = null) {
      calls.push(['block', id, reason, info]);
      const q = byId.get(id);
      if (!q || q.status === 'blocked') return ok();
      q.blockedFrom = q.status; q.status = 'blocked'; q.blockedReason = reason; q.blockedInfo = info;
      return ok({ effects: [{ t: 'broadcastQuest', questId: id }] });
    },
    unblock(id, reason) {
      calls.push(['unblock', id, reason]);
      const q = byId.get(id);
      if (!q || q.status !== 'blocked' || q.blockedReason !== reason) return ok();
      const next = q.budgetOut ? { reason: 'budget', info: null } : hooks.deriveBlocked(q);
      if (next && next.reason === reason) { q.blockedInfo = next.info; return ok(); }
      if (next) { q.blockedReason = next.reason; q.blockedInfo = next.info; return ok(); }
      q.status = q.blockedFrom; q.blockedReason = null; q.blockedInfo = null; q.blockedFrom = null;
      return ok({ effects: [{ t: 'broadcastQuest', questId: id }] });
    },
    dropMember(agentId, roomId, cancelReason) {
      calls.push(['dropMember', agentId, roomId, cancelReason]);
      const effects = [];
      for (const q of store.activeByRoom(roomId)) {
        q.participants = q.participants.filter((x) => x !== agentId);
        for (const s of q.subs) {
          if (s.agentId === agentId && s.status === 'queued' && !s.dispatchedAt) {
            s.status = 'cancelled'; s.cancelReason = cancelReason;
            effects.push({ t: 'dequeue', agentId, questId: q.id, subId: s.id });
          }
        }
      }
      return ok({ effects });
    },
    roomDeleted(roomId) {
      calls.push(['roomDeleted', roomId]);
      const effects = [];
      for (const q of store.activeByRoom(roomId)) {
        q.status = 'cancelled'; q.cancelReason = 'roomDeleted';
        for (const s of q.subs) if (s.status === 'queued' && !s.dispatchedAt) { s.status = 'cancelled'; s.cancelReason = 'quest'; effects.push({ t: 'dequeue', agentId: s.agentId, questId: q.id, subId: s.id }); }
      }
      return ok({ effects });
    },
  };
  return store;
}

// 가짜 시계
export function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.add = (ms) => { t += ms; };
  return now;
}
