// 방 규칙·직업 지시 변경 hook 주입: /hook 응답 계산과 /hook-ack 처리 (기획서 v4 2.1~2.3, 업무 계약 3.4·5장)
//  - reply(): 메모리 값만 읽어 응답을 계산한다. 디스크·네트워크를 건드리지 않으므로 onHook보다 먼저 부른다.
//  - ack():   emit.js가 stdout을 쓴 뒤 보낸 nonce로만 갱신한다(한 번 더 넣기 원칙).
//             offer.room → injected / injectedRecord, offer.prompt → promptInjected / promptInjectedRecord,
//             offer.office → officeInjected / officeInjectedRecord (없는 쪽은 그대로)
//             offer.deferred(길이 때문에 이번에 뺀 부분) → 그 주입 상태·record를 null로 비운다 → 다음 UserPromptSubmit이 보낸다
//  - 최종 text가 너무 길면(overlayContext overLimit) reply에 warnLength를 붙인다 — 출근·대화(sessionId)당 한 번만
//  - restore(): 출근할 때 같은 대화면 세 record에서 injected·promptInjected·officeInjected를 되살린다.
import { overlayContext, OVERLAY_EVENTS } from './instructions-overlay.js';
import {
  createOffers, injectedFromOffer, recordOf, restoreInjected,
  promptInjectedFromOffer, promptRecordOf, restorePromptInjected,
  officeInjectedFromOffer, officeRecordOf, restoreOfficeInjected,
} from './inject-state.js';
import type { OfferPart, RoomInjected, PromptInjected, OfficeInjected, RoomRecord, PromptRecord, OfficeRecord } from './inject-state.js';
import type { Effective, OfficeEffective, OverlayInput, OverlayResult } from './instructions-overlay.js';
import { recordOnSessionStart } from './recorded-prompt.js';

// 주입 상태를 가진 동료 (agents.json 항목 중 이 모듈이 읽고 쓰는 필드)
export type InjectorAgent = {
  id: string;
  sessionId?: string | null;
  recordedPrompt?: unknown;
  // 이 모듈이 쓰는 값은 RoomInjected·RoomRecord 등이지만, 저장값을 그대로 들고 있는 동료도 받도록 unknown으로 둔다
  injected?: unknown;
  injectedRecord?: unknown;
  promptInjected?: unknown;
  promptInjectedRecord?: unknown;
  officeInjected?: unknown;
  officeInjectedRecord?: unknown;
};
// 이 모듈이 읽는 hook 페이로드 필드 (외부 JSON)
export type InjectHookEvent = { hook_event_name?: unknown; session_id?: unknown; source?: unknown };
export type InjectReply = { status: 204; body?: undefined; nonce?: undefined; warnLength?: undefined } | { status: 200; body: string; nonce: string | null; warnLength?: number };
export type InjectorOpts<A extends InjectorAgent> = {
  effectiveFor?: (a: A) => Effective | null | undefined;
  promptTargetFor?: (a: A) => unknown;
  officeFor?: (a: A) => OfficeEffective | null | undefined;
  launchFor?: (a: A) => unknown;
  lang?: () => string | undefined;
  onError?: (e: unknown) => void;
  ttlMs?: number;
  now?: () => number;
  overlay?: (input: OverlayInput) => OverlayResult | null;
};

export const INJECT_EVENTS = new Set<unknown>(OVERLAY_EVENTS);
const NONCE_RE = /^[0-9a-f]{16,128}$/;
const PARTS: OfferPart[] = ['prompt', 'office', 'room'];
// offer.deferred → 알려진 부분 이름만 중복 없이
const deferredOf = (offer: { deferred?: unknown } | null | undefined): OfferPart[] => (Array.isArray(offer?.deferred) ? [...new Set((offer.deferred as unknown[]).filter((k): k is OfferPart => PARTS.includes(k as OfferPart)))] : []);

// 응답 계산에 쓸 "이 hook 처리가 끝난 뒤"의 동료 모습 (순수 계산 — a는 바꾸지 않는다).
// reply()는 onHook보다 먼저 돈다. SessionStart compact·clear는 onHook에서 recordedPrompt를 이 PTY의 실행 인자(launch)로
// 다시 기록하므로, 그 전에 옛 기록으로 promptState를 계산하면 이미 지금 값으로 뜬 PTY에 불필요한 변경 블록이 나간다.
// 그래서 같은 recordOnSessionStart로 예상 기록을 만들어 계산한다. launch가 없으면(PTY 없음) 기록은 그대로다.
export function expectedView<A extends InjectorAgent>(a: A, ev: InjectHookEvent | null | undefined, { sid = a.sessionId, launch = null }: { sid?: string | null; launch?: unknown } = {}): A {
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
// overlay → 블록 계산 함수(기본 overlayContext — 테스트에서 길이 초과·deferred 모양을 넣으려고 바꿀 수 있다)
export function createInjector<A extends InjectorAgent = InjectorAgent>({ effectiveFor = () => null, promptTargetFor = () => null, officeFor = () => null, launchFor = () => null, lang = () => undefined, onError = () => {}, ttlMs = 60_000, now = Date.now, overlay = overlayContext }: InjectorOpts<A> = {}) {
  type Slot = { offers: ReturnType<typeof createOffers>; sessions: Map<string, { sid: string | null | undefined; at: number; deferred: OfferPart[] }>; warned: Set<string | null | undefined> };
  const perAgent = new Map<string, Slot>(); // agentId → { offers, sessions: Map<nonce, { sid, at }>, warned: Set<sid> }
  const slot = (a: A): Slot => {
    let s = perAgent.get(a.id);
    if (!s) perAgent.set(a.id, (s = { offers: createOffers({ ttlMs, now }), sessions: new Map(), warned: new Set() }));
    return s;
  };

  // → { status: 204 } | { status: 200, body: string, nonce: string | null, warnLength?: number }
  //   warnLength: 블록이 너무 길다(overLimit) — 이 출근·이 대화에서 처음일 때만 붙는다(부르는 쪽이 경고 로그)
  // 어떤 예외가 나도 204(빈 응답)로 빠진다 → emit.js는 아무것도 쓰지 않고, 다음 회차에 다시 넣는다
  function reply(a: A | null | undefined, ev: InjectHookEvent | null | undefined): InjectReply {
    try {
      return compute(a, ev);
    } catch (e) {
      try { onError(e); } catch {}
      return { status: 204 };
    }
  }

  function compute(a: A | null | undefined, ev: InjectHookEvent | null | undefined): InjectReply {
    const event = ev?.hook_event_name;
    if (!a || !ev || !INJECT_EVENTS.has(event)) return { status: 204 };
    // SessionStart에서 대화가 바뀌면(/clear·/resume 등) injected를 그 대화 기준으로 다시 맞춘다
    // (그 대화의 injectedRecord가 있으면 복원, 없으면 null)
    const sid = typeof ev.session_id === 'string' && ev.session_id ? ev.session_id : a.sessionId;
    if (event === 'SessionStart' && sid !== a.sessionId) restoreFor(a, sid);
    const r = overlay({
      event: event as string, effective: effectiveFor(a), injected: (a.injected ?? null) as RoomInjected | null,
      officeEffective: officeFor(a) ?? null, officeInjected: (a.officeInjected ?? null) as OfficeInjected | null,
      promptTarget: promptTargetFor(expectedView(a, ev, { sid, launch: launchFor(a) ?? null })) ?? null, promptInjected: a.promptInjected ?? null, lang: lang(),
    });
    if (!r || typeof r.text !== 'string' || !r.text) return { status: 204 };
    const body = JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: r.text } });
    const s = slot(a);
    // 출력은 자르지 않는다. 경고만 대화당 한 번
    const warn = r.overLimit && !s.warned.has(sid) ? (s.warned.add(sid), { warnLength: Number.isFinite(r.length) ? r.length : r.text.length }) : {};
    if (!r.offer) return { status: 200, body, nonce: null, ...warn }; // SubagentStart: 상태를 바꾸지 않는다
    // offer 저장소(inject-state createOffers)에는 세 부분만 넘긴다. deferred(길이 때문에 이번에 뺀 부분)는 nonce 기록에 따로 둔다
    //  — freezeOffer는 room·prompt·office만 굳히고, 세 부분이 다 없으면 예전 평평한 모양(room)으로 읽는다. { prompt: null }은 빈 offer가 된다
    const parts: Record<string, unknown> = {};
    for (const k of PARTS) if (r.offer[k]) parts[k] = r.offer[k];
    const deferred = deferredOf(r.offer);
    const nonce = s.offers.add(Object.keys(parts).length ? parts : { prompt: null });
    const cut = now() - ttlMs; // offers와 같은 수명으로 정리 (Map은 넣은 순서라 앞에서부터 지운다)
    for (const [k, v] of s.sessions) if (v.at <= cut) s.sessions.delete(k); else break;
    s.sessions.set(nonce, { sid, at: now(), deferred });
    return { status: 200, body, nonce, ...warn };
  }

  // → true면 상태가 바뀌었다(저장·push 필요). 모르는 nonce·다른 대화의 늦은 ack는 false(멱등)
  function ack(a: A | null | undefined, nonce: unknown): boolean {
    if (!a || typeof nonce !== 'string' || !NONCE_RE.test(nonce)) return false;
    const s = perAgent.get(a.id);
    if (!s) return false;
    const offer = s.offers.take(nonce);
    const { sid, deferred = [] }: { sid?: string | null; deferred?: readonly OfferPart[] } = s.sessions.get(nonce) ?? {};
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
    // 길이 때문에 이번 블록에서 뺀 부분: 이미 주입된 것으로 남지 않게 비운다(SessionStart에서 대화가 비워진 경우 등)
    for (const k of deferred) {
      if (k === 'room') { a.injected = null; a.injectedRecord = null; }
      else if (k === 'prompt') { a.promptInjected = null; a.promptInjectedRecord = null; }
      else if (k === 'office') { a.officeInjected = null; a.officeInjectedRecord = null; }
    }
    return !!(offer.room || offer.prompt || offer.office || deferred.length);
  }

  // 대화 sid 기준으로 세 주입 상태를 record에서 다시 맞춘다(같은 대화면 복원, 다르면 null)
  function restoreFor(a: A, sid: string | null | undefined) {
    a.injected = restoreInjected(a.injectedRecord, sid);
    a.promptInjected = restorePromptInjected(a.promptInjectedRecord, sid);
    a.officeInjected = restoreOfficeInjected(a.officeInjectedRecord, sid);
  }

  // 출근할 때(summon에서 sessionId를 정한 뒤)
  // 길이 경고 기록도 출근마다 새로 시작한다(출근·대화당 한 번)
  const restore = (a: A) => { perAgent.get(a.id)?.warned.clear(); restoreFor(a, a.sessionId); };

  const forget = (a: A) => perAgent.delete(a.id);

  return { reply, ack, restore, forget };
}
