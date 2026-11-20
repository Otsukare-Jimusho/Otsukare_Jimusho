// 방 규칙·직업 지시 변경 hook 주입: /hook 응답 계산과 /hook-ack 처리 (기획서 v4 2.1~2.3, 업무 계약 3.4·5장)
//  - reply(): 메모리 값만 읽어 응답을 계산한다. 디스크·네트워크를 건드리지 않으므로 onHook보다 먼저 부른다.
//  - ack():   emit.js가 stdout을 쓴 뒤 보낸 nonce로만 갱신한다(한 번 더 넣기 원칙).
//             offer.room → injected / injectedRecord, offer.prompt → promptInjected / promptInjectedRecord,
//             offer.office → officeInjected / officeInjectedRecord (없는 쪽은 그대로)
//  - restore(): 출근할 때 같은 대화면 세 record에서 injected·promptInjected·officeInjected를 되살린다.
import { overlayContext, OVERLAY_EVENTS } from './instructions-overlay.js';
import {
  createOffers, injectedFromOffer, recordOf, restoreInjected,
  promptInjectedFromOffer, promptRecordOf, restorePromptInjected,
  officeInjectedFromOffer, officeRecordOf, restoreOfficeInjected,
} from './inject-state.js';
import { recordOnSessionStart } from './recorded-prompt.js';

export const INJECT_EVENTS = new Set(OVERLAY_EVENTS);
const NONCE_RE = /^[0-9a-f]{16,128}$/;

// 응답 계산에 쓸 "이 hook 처리가 끝난 뒤"의 동료 모습 (순수 계산 — a는 바꾸지 않는다).
// reply()는 onHook보다 먼저 돈다. SessionStart compact·clear는 onHook에서 recordedPrompt를 이 PTY의 실행 인자(launch)로
// 다시 기록하므로, 그 전에 옛 기록으로 promptState를 계산하면 이미 지금 값으로 뜬 PTY에 불필요한 변경 블록이 나간다.
// 그래서 같은 recordOnSessionStart로 예상 기록을 만들어 계산한다. launch가 없으면(PTY 없음) 기록은 그대로다.
export function expectedView(a, ev, { sid = a.sessionId, launch = null } = {}) {
  const source = ev?.source;
  if (ev?.hook_event_name !== 'SessionStart' || (source !== 'compact' && source !== 'clear') || !launch) return a;
  return { ...a, sessionId: sid, recordedPrompt: recordOnSessionStart(a.recordedPrompt ?? null, { source, sessionId: sid, launch }) };
}

// effectiveFor(agent) → rooms.js effectiveOf() 결과(null | { roomId, rulesRev, name, rules })
// promptTargetFor(agent) → recorded-prompt.js promptTargetOf() 결과(null | { parts, text }) — stale일 때만 값이 있다
//   (SessionStart compact·clear에서는 expectedView로 재기록을 예상한 모습이 들어온다)
// officeFor(agent) → rooms.js officeEffectiveOf() 결과(null | { rulesRev, rules }) — 로비 포함 모든 동료에게 같다
// launchFor(agent) → 그 동료의 지금 PTY 실행 인자({ parts, text }) | null
// lang() → 주입 블록 언어(서버 언어),  onError(e) → 응답 계산 중 예외 기록(응답은 204로 빠진다)
export function createInjector({ effectiveFor = () => null, promptTargetFor = () => null, officeFor = () => null, launchFor = () => null, lang = () => undefined, onError = () => {}, ttlMs = 60_000, now = Date.now } = {}) {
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
    if (event === 'SessionStart' && sid !== a.sessionId) restoreFor(a, sid);
    const r = overlayContext({
      event, effective: effectiveFor(a), injected: a.injected ?? null,
      officeEffective: officeFor(a) ?? null, officeInjected: a.officeInjected ?? null,
      promptTarget: promptTargetFor(expectedView(a, ev, { sid, launch: launchFor(a) ?? null })) ?? null, promptInjected: a.promptInjected ?? null, lang: lang(),
    });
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
    if (offer.room) {
      a.injected = injectedFromOffer(offer.room);
      a.injectedRecord = recordOf(a.injected, a.sessionId);
    }
    if (offer.prompt) {
      a.promptInjected = promptInjectedFromOffer(offer.prompt);
      a.promptInjectedRecord = promptRecordOf(a.promptInjected, a.sessionId);
    }
    if (offer.office) {
      a.officeInjected = officeInjectedFromOffer(offer.office);
      a.officeInjectedRecord = officeRecordOf(a.officeInjected, a.sessionId);
    }
    return !!(offer.room || offer.prompt || offer.office);
  }

  // 대화 sid 기준으로 세 주입 상태를 record에서 다시 맞춘다(같은 대화면 복원, 다르면 null)
  function restoreFor(a, sid) {
    a.injected = restoreInjected(a.injectedRecord, sid);
    a.promptInjected = restorePromptInjected(a.promptInjectedRecord, sid);
    a.officeInjected = restoreOfficeInjected(a.officeInjectedRecord, sid);
  }

  // 출근할 때(summon에서 sessionId를 정한 뒤)
  const restore = (a) => restoreFor(a, a.sessionId);

  const forget = (a) => perAgent.delete(a.id);

  return { reply, ack, restore, forget };
}
