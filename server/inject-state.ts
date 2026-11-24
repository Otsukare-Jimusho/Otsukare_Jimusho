// 방 규칙 주입 상태 (기획서 v4 2.2·2.3, 업무 계약 3.3)
//  - effective: 지금 따라야 할 규칙 (rooms.js effectiveOf) — null | { roomId, rulesRev, ... }
//  - injected:  ack로 확인된 마지막 주입 — null | { roomId, rulesRev, text }  (해제 블록이 ack되면 null)
//  - offered:   nonce → offer Map. 응답이 겹쳐도 서로 덮어쓰지 않고, ack는 자기 nonce의 내용으로만 injected를 갱신한다
// 1.5 (업무 계약 5.1·5.5): 직업·추가 지시 변경도 같은 모양으로 다룬다
//  - promptTarget:   null | { parts, text }  (recorded-prompt.js promptTargetOf — promptState가 stale일 때만)
//  - promptInjected: ack로 확인된 마지막 지시 변경 주입 — null | { parts, text }  (되돌림 블록이 ack되면 null)
//  - offer:          { prompt?: { parts|null, text|null }, office?: { rulesRev, text|null }, room?: { roomId, rulesRev, text|null } }
//                    ack 때 room이 있으면 injected, prompt가 있으면 promptInjected, office가 있으면 officeInjected만 갱신한다
//                    (없는 쪽은 건드리지 않는다)
import { randomBytes } from 'node:crypto';
import { sameParts } from './recorded-prompt.js';

export type RoomInjected = { roomId: string; rulesRev: number; text: string };
export type PromptParts = { job: unknown; role: string };
export type PromptInjected = { parts: PromptParts; text: string };
export type OfficeInjected = { rulesRev: number; text: string };
// agents.json에 저장하는 record: 주입 상태 + 그 대화 id
export type RoomRecord = RoomInjected & { sessionId: string };
export type PromptRecord = PromptInjected & { sessionId: string };
export type OfficeRecord = OfficeInjected & { sessionId: string };
export type RoomOffer = { roomId: string | null; rulesRev: number | null; text: string | null };
export type PromptOffer = { parts: PromptParts | null; text: string | null };
export type OfficeOffer = { rulesRev: number | null; text: string | null };
export type OfferPart = 'prompt' | 'office' | 'room';
export type Offer = { room?: RoomOffer; prompt?: PromptOffer; office?: OfficeOffer; deferred?: readonly OfferPart[] };
// 주입 상태를 가진 동료 (agents.json의 동료 중 이 모듈이 읽는 필드)
export type InjectAgent = { status?: string | null; injected?: unknown; promptInjected?: unknown; officeInjected?: unknown };

// 저장된 record·offer는 디스크·다른 모듈에서 온 값이라 모양을 모른다 → 객체인지만 보고 필드는 하나씩 좁힌다
type Loose = Record<string, unknown>;
const norm = (v: unknown): Loose | null => (v && typeof v === 'object' ? (v as Loose) : null);

// 텍스트(언어)가 아니라 roomId·rulesRev로 비교한다. 둘 다 null이면 같다
export function same(effective: unknown, injected: unknown): boolean {
  const a = norm(effective), b = norm(injected);
  if (!a || !b) return !a && !b;
  return a.roomId === b.roomId && a.rulesRev === b.rulesRev;
}

// 새 모양 offer({ room?, prompt? })인지. 예전 평평한 모양({ roomId, rulesRev, text })은 room 하나로 본다
const isWrapped = (o: Loose | null) => !!o && ('room' in o || 'prompt' in o || 'office' in o || 'deferred' in o);
const roomPartOf = (offer: unknown) => { const o = norm(offer); return isWrapped(o) ? norm(o!.room) : o; };

// ack된 offer의 room 부분(offer.room) → 새 injected. 해제 블록(text null)이면 null
//  (offer 전체를 넘겨도 room 부분을 쓴다. room이 없으면 null — ack에서는 "있는 쪽만" 갱신할 것)
export function injectedFromOffer(offer: unknown): RoomInjected | null {
  const o = roomPartOf(offer);
  if (!o || o.roomId == null || typeof o.text !== 'string') return null;
  return { roomId: o.roomId as string, rulesRev: o.rulesRev as number, text: o.text };
}

// injected → agents.json에 저장할 injectedRecord
export function recordOf(injected: unknown, sessionId: string | null | undefined): RoomRecord | null {
  const i = norm(injected);
  return i && sessionId ? { sessionId, roomId: i.roomId as string, rulesRev: i.rulesRev as number, text: i.text as string } : null;
}

// 출근할 때: 같은 대화(sessionId)면 복원, 새 대화거나 형식이 깨졌으면 null
export function restoreInjected(record: unknown, sessionId: string | null | undefined): RoomInjected | null {
  const r = norm(record);
  if (!r || !sessionId || r.sessionId !== sessionId) return null;
  if (typeof r.roomId !== 'string' || !r.roomId || !Number.isFinite(r.rulesRev) || typeof r.text !== 'string') return null;
  return { roomId: r.roomId, rulesRev: r.rulesRev as number, text: r.text };
}

// 출근 중이고 따라야 할 규칙과 확인된 주입이 다르면 true (규칙 없는 동료는 null == null 이라 false)
export function rulesPending(agent: InjectAgent | null | undefined, effective: unknown): boolean {
  if (!agent || !agent.status || agent.status === 'offline') return false;
  return !same(effective, agent.injected);
}

// ── 직업·추가 지시 변경 (1.5) ──

const promptOk = (v: unknown) => { const p = norm(v); return p && norm(p.parts) && typeof p.text === 'string' ? (p as { parts: Loose; text: string }) : null; };
const copyParts = (parts: Loose): PromptParts => structuredClone({ job: parts.job ?? null, role: typeof parts.role === 'string' ? parts.role : '' });

// parts로 비교한다(텍스트·언어 무시). 둘 다 null이면 같다
export function samePrompt(target: unknown, injected: unknown): boolean {
  const a = norm(target), b = norm(injected);
  if (!a || !b) return !a && !b;
  return sameParts(a.parts, b.parts);
}

// ack된 offer의 prompt 부분(offer.prompt) → 새 promptInjected. 되돌림 블록(parts null)이면 null
export function promptInjectedFromOffer(promptOffer: unknown): PromptInjected | null {
  const p = promptOk(promptOffer);
  return p ? { parts: copyParts(p.parts), text: p.text } : null;
}

// promptInjected → agents.json에 저장할 promptInjectedRecord
export function promptRecordOf(promptInjected: unknown, sessionId: string | null | undefined): PromptRecord | null {
  const p = promptOk(promptInjected);
  return p && sessionId ? { sessionId, parts: copyParts(p.parts), text: p.text } : null;
}

// 출근·SessionStart(대화 바뀜): 같은 대화(sessionId)면 복원, 새 대화거나 형식이 깨졌으면 null
export function restorePromptInjected(record: unknown, sessionId: string | null | undefined): PromptInjected | null {
  const r = norm(record);
  if (!r || !sessionId || r.sessionId !== sessionId) return null;
  return promptInjectedFromOffer(r);
}

// 출근 중이고 지시 변경 target과 확인된 주입이 다르면 true (아무것도 바꾸지 않은 동료는 null == null 이라 false)
export function promptPending(agent: InjectAgent | null | undefined, target: unknown): boolean {
  if (!agent || !agent.status || agent.status === 'offline') return false;
  return !samePrompt(target, agent.promptInjected);
}

// ── 사무소 공통 규칙 (2단계, 업무 계약 6.2) ──
//  - officeEffective: rooms.js officeEffectiveOf — null | { rulesRev, rules }
//  - officeInjected:  ack로 확인된 마지막 사무소 규칙 주입 — null | { rulesRev, text }  (해제 블록이 ack되면 null)
//  - offer.office:    { rulesRev, text|null }  (text null = 해제 블록)

const officeOk = (v: unknown) => { const o = norm(v); return o && Number.isFinite(o.rulesRev) && typeof o.text === 'string' && o.text ? (o as OfficeInjected) : null; };

// rulesRev로 비교한다(텍스트·언어 무시). 둘 다 null이면 같다
export function sameOffice(effective: unknown, injected: unknown): boolean {
  const a = norm(effective), b = norm(injected);
  if (!a || !b) return !a && !b;
  return a.rulesRev === b.rulesRev;
}

// ack된 offer의 office 부분(offer.office) → 새 officeInjected. 해제 블록(text null)이면 null
//  (offer 전체를 넘겨도 office 부분을 쓴다)
export function officeInjectedFromOffer(officeOffer: unknown): OfficeInjected | null {
  const w = norm(officeOffer);
  const o = officeOk(w && 'office' in w ? w.office : w);
  return o ? { rulesRev: o.rulesRev, text: o.text } : null;
}

// officeInjected → agents.json에 저장할 officeInjectedRecord
export function officeRecordOf(officeInjected: unknown, sessionId: string | null | undefined): OfficeRecord | null {
  const o = officeOk(officeInjected);
  return o && sessionId ? { sessionId, rulesRev: o.rulesRev, text: o.text } : null;
}

// 출근·SessionStart(대화 바뀜): 같은 대화(sessionId)면 복원, 새 대화거나 형식이 깨졌으면 null
export function restoreOfficeInjected(record: unknown, sessionId: string | null | undefined): OfficeInjected | null {
  const r = norm(record);
  if (!r || !sessionId || r.sessionId !== sessionId) return null;
  const o = officeOk(r);
  return o ? { rulesRev: o.rulesRev, text: o.text } : null;
}

// 출근 중이고 사무소 규칙과 확인된 주입이 다르면 true (사무소 규칙이 없으면 null == null 이라 false)
export function officePending(agent: InjectAgent | null | undefined, officeEffective: unknown): boolean {
  if (!agent || !agent.status || agent.status === 'offline') return false;
  return !sameOffice(officeEffective, agent.officeInjected);
}

// offer를 넣은 시점의 사본으로 굳힌다. 없는 쪽은 키 자체를 두지 않는다
const freezeOffice = (o: Loose): OfficeOffer => Object.freeze({ rulesRev: Number.isFinite(o.rulesRev) ? (o.rulesRev as number) : null, text: typeof o.text === 'string' ? o.text : null });
// 예전부터 room 부분은 모양을 검사하지 않고 그대로 굳힌다(타입만 붙임)
const freezeRoom = (r: Loose): RoomOffer => Object.freeze({ roomId: (r.roomId ?? null) as string | null, rulesRev: (r.rulesRev ?? null) as number | null, text: (r.text ?? null) as string | null });
const freezePrompt = (p: Loose): PromptOffer => Object.freeze({
  parts: norm(p.parts) ? Object.freeze(copyParts(p.parts as Loose)) : null,
  text: typeof p.text === 'string' ? p.text : null,
});
function freezeOffer(offer: unknown): Readonly<Offer> {
  const o = norm(offer);
  if (!o) return Object.freeze({});
  if (!isWrapped(o)) return Object.freeze({ room: freezeRoom(o) }); // 예전 평평한 모양 → room 하나
  const out: Offer = {};
  if (norm(o.room)) out.room = freezeRoom(o.room as Loose);
  if (norm(o.prompt)) out.prompt = freezePrompt(o.prompt as Loose);
  if (norm(o.office)) out.office = freezeOffice(o.office as Loose);
  const d = deferredOf(o);
  if (d.length) out.deferred = Object.freeze(d);
  return Object.freeze(out);
}

// 나눠 보내기(qa D3-1): 길이 한도 때문에 이번 응답에서 빠진 부분 이름들. 모르는 값은 버린다
//  SessionStart의 ack 때 이 부분들의 주입 상태(injected·promptInjected·officeInjected와 record)를 null로 비운다 (dev4)
export const DEFERRABLE_PARTS: readonly OfferPart[] = Object.freeze(['prompt', 'office', 'room'] as const);
export function deferredOf(offer: unknown): OfferPart[] {
  const d = norm(offer)?.deferred;
  return Array.isArray(d) ? DEFERRABLE_PARTS.filter((k) => d.includes(k)) : [];
}

// 동료 1명분 nonce Map. ttlMs 지난 항목은 add/take/prune 때 정리한다
export type Offers = ReturnType<typeof createOffers>;
export function createOffers({ ttlMs = 60_000, now = Date.now }: { ttlMs?: number; now?: () => number } = {}) {
  const map = new Map<string, { offer: Readonly<Offer>; at: number }>(); // nonce → { offer, at }
  const prune = () => {
    const cut = now() - ttlMs;
    for (const [k, v] of map) if (v.at <= cut) map.delete(k);
    return map.size;
  };
  return {
    add(offer: unknown): string {
      prune();
      let nonce: string;
      do nonce = randomBytes(16).toString('hex'); while (map.has(nonce));
      map.set(nonce, { offer: freezeOffer(offer), at: now() });
      return nonce;
    },
    // 한 번만 꺼낼 수 있다(멱등 ack: 두 번째는 null). 만료됐으면 null
    take(nonce: string): Readonly<Offer> | null {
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
