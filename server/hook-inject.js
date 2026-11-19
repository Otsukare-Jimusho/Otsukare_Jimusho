// 방 규칙 hook 주입: /hook 응답 계산과 /hook-ack 처리 (기획서 v4 2.1~2.3, 업무 계약 3.4)
//  - reply(): 메모리 값만 읽어 응답을 계산한다. 디스크·네트워크를 건드리지 않으므로 onHook보다 먼저 부른다.
//  - ack():   emit.js가 stdout을 쓴 뒤 보낸 nonce로만 injected / injectedRecord를 갱신한다(한 번 더 넣기 원칙).
//  - restore(): 출근할 때 같은 대화면 injectedRecord에서 injected를 되살린다.
import { overlayContext, OVERLAY_EVENTS } from './instructions-overlay.js';
import { createOffers, injectedFromOffer, recordOf, restoreInjected } from './inject-state.js';

export const INJECT_EVENTS = new Set(OVERLAY_EVENTS);
const NONCE_RE = /^[0-9a-f]{16,128}$/;

// effectiveFor(agent) → rooms.js effectiveOf() 결과(null | { roomId, rulesRev, name, rules })
// lang() → 주입 블록 언어(서버 언어),  onError(e) → 응답 계산 중 예외 기록(응답은 204로 빠진다)
export function createInjector({ effectiveFor = () => null, lang = () => undefined, onError = () => {}, ttlMs = 60_000, now = Date.now } = {}) {
  const perAgent = new Map(); // agentId → { offers, sessions: Map<nonce, { sid, at }> }
  const slot = (a) => {
    let s = perAgent.get(a.id);
    if (!s) perAgent.set(a.id, (s = { offers: createOffers({ ttlMs, now }), sessions: new Map() }));
    return s;
  };

  // → { status: 204 } | { status: 200, body: string, nonce: string | null }
  // 어떤 예외가 나도 204(빈 응답)로 빠진다 → emit.js는 아무것도 쓰지 않고, 다음 회차에 다시 넣는다
  function reply(a, ev) {
    try {
      return compute(a, ev);
    } catch (e) {
      try { onError(e); } catch {}
      return { status: 204 };
    }
  }

  function compute(a, ev) {
    const event = ev?.hook_event_name;
    if (!a || !INJECT_EVENTS.has(event)) return { status: 204 };
    // SessionStart에서 대화가 바뀌면(/clear·/resume 등) injected를 그 대화 기준으로 다시 맞춘다
    // (그 대화의 injectedRecord가 있으면 복원, 없으면 null)
    const sid = typeof ev.session_id === 'string' && ev.session_id ? ev.session_id : a.sessionId;
    if (event === 'SessionStart' && sid !== a.sessionId) a.injected = restoreInjected(a.injectedRecord, sid);
    const r = overlayContext({ event, effective: effectiveFor(a), injected: a.injected ?? null, lang: lang() });
    if (!r || typeof r.text !== 'string' || !r.text) return { status: 204 };
    const body = JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: r.text } });
    if (!r.offer) return { status: 200, body, nonce: null }; // SubagentStart: 상태를 바꾸지 않는다
    const s = slot(a);
    const nonce = s.offers.add(r.offer);
    const cut = now() - ttlMs; // offers와 같은 수명으로 정리 (Map은 넣은 순서라 앞에서부터 지운다)
    for (const [k, v] of s.sessions) if (v.at <= cut) s.sessions.delete(k); else break;
    s.sessions.set(nonce, { sid, at: now() });
    return { status: 200, body, nonce };
  }

  // → true면 상태가 바뀌었다(저장·push 필요). 모르는 nonce·다른 대화의 늦은 ack는 false(멱등)
  function ack(a, nonce) {
    if (!a || typeof nonce !== 'string' || !NONCE_RE.test(nonce)) return false;
    const s = perAgent.get(a.id);
    if (!s) return false;
    const offer = s.offers.take(nonce);
    const sid = s.sessions.get(nonce)?.sid;
    s.sessions.delete(nonce);
    if (!offer || sid !== a.sessionId) return false;
    a.injected = injectedFromOffer(offer);
    a.injectedRecord = recordOf(a.injected, a.sessionId);
    return true;
  }

  // 출근할 때(summon에서 sessionId를 정한 뒤)
  function restore(a) {
    a.injected = restoreInjected(a.injectedRecord, a.sessionId);
  }

  const forget = (a) => perAgent.delete(a.id);

  return { reply, ack, restore, forget };
}
