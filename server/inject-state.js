// 방 규칙 주입 상태 (기획서 v4 2.2·2.3, 업무 계약 3.3)
//  - effective: 지금 따라야 할 규칙 (rooms.js effectiveOf) — null | { roomId, rulesRev, ... }
//  - injected:  ack로 확인된 마지막 주입 — null | { roomId, rulesRev, text }  (해제 블록이 ack되면 null)
//  - offered:   nonce → offer Map. 응답이 겹쳐도 서로 덮어쓰지 않고, ack는 자기 nonce의 내용으로만 injected를 갱신한다
import { randomBytes } from 'node:crypto';

const norm = (v) => (v && typeof v === 'object' ? v : null);

// 텍스트(언어)가 아니라 roomId·rulesRev로 비교한다. 둘 다 null이면 같다
export function same(effective, injected) {
  const a = norm(effective), b = norm(injected);
  if (!a || !b) return !a && !b;
  return a.roomId === b.roomId && a.rulesRev === b.rulesRev;
}

// ack된 offer → 새 injected. 해제 블록(text null)이면 null
export function injectedFromOffer(offer) {
  const o = norm(offer);
  if (!o || o.roomId == null || typeof o.text !== 'string') return null;
  return { roomId: o.roomId, rulesRev: o.rulesRev, text: o.text };
}

// injected → agents.json에 저장할 injectedRecord
export function recordOf(injected, sessionId) {
  const i = norm(injected);
  return i && sessionId ? { sessionId, roomId: i.roomId, rulesRev: i.rulesRev, text: i.text } : null;
}

// 출근할 때: 같은 대화(sessionId)면 복원, 새 대화거나 형식이 깨졌으면 null
export function restoreInjected(record, sessionId) {
  const r = norm(record);
  if (!r || !sessionId || r.sessionId !== sessionId) return null;
  if (typeof r.roomId !== 'string' || !r.roomId || !Number.isFinite(r.rulesRev) || typeof r.text !== 'string') return null;
  return { roomId: r.roomId, rulesRev: r.rulesRev, text: r.text };
}

// 출근 중이고 따라야 할 규칙과 확인된 주입이 다르면 true (규칙 없는 동료는 null == null 이라 false)
export function rulesPending(agent, effective) {
  if (!agent || !agent.status || agent.status === 'offline') return false;
  return !same(effective, agent.injected);
}

// 동료 1명분 nonce Map. ttlMs 지난 항목은 add/take/prune 때 정리한다
export function createOffers({ ttlMs = 60_000, now = Date.now } = {}) {
  const map = new Map(); // nonce → { offer, at }
  const prune = () => {
    const cut = now() - ttlMs;
    for (const [k, v] of map) if (v.at <= cut) map.delete(k);
    return map.size;
  };
  return {
    add(offer) {
      prune();
      let nonce;
      do nonce = randomBytes(16).toString('hex'); while (map.has(nonce));
      const o = norm(offer) || {};
      map.set(nonce, { offer: Object.freeze({ roomId: o.roomId ?? null, rulesRev: o.rulesRev ?? null, text: o.text ?? null }), at: now() });
      return nonce;
    },
    // 한 번만 꺼낼 수 있다(멱등 ack: 두 번째는 null). 만료됐으면 null
    take(nonce) {
      prune();
      const v = map.get(nonce);
      if (!v) return null;
      map.delete(nonce);
      return v.offer;
    },
    prune,
    get size() { return map.size; },
  };
}
