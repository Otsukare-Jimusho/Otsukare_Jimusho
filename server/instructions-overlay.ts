// 방 규칙을 hook additionalContext로 넣을 블록을 계산한다 (기획서 v4 2.1·2.4, 업무 계약 3.2)
//  - 상태를 바꾸지 않는 순수 함수다. 서버는 이 결과의 offer를 nonce Map(inject-state.js)에 넣고,
//    ack가 오면 그때 injected를 갱신한다
//  - 문구는 public/i18n.js의 prompt.overlay.* (서버 언어로 렌더). 언어가 바뀌어도 rev가 같으면 다시 넣지 않는다
//    → 비교는 텍스트가 아니라 roomId·rulesRev로 한다 (inject-state.js same())
import { t, getLang, normalizeLang } from '../public/i18n.js';
import { same, samePrompt, sameOffice } from './inject-state.js';
import type { RoomOffer, PromptOffer, OfficeOffer, OfferPart, RoomInjected, OfficeInjected } from './inject-state.js';

// rooms.js effectiveOf() 결과
export type Effective = { roomId: string; rulesRev: number; name: string; rules: string; locks?: string[] };
// rooms.js officeEffectiveOf() 결과
export type OfficeEffective = { rulesRev: number; rules: string };
// recorded-prompt.js promptTargetOf() 결과
export type PromptTarget = { parts: object; text: string };
export type OverlayEvent = 'SessionStart' | 'UserPromptSubmit' | 'SubagentStart';
export type OverlayOffer = { room?: RoomOffer; prompt?: PromptOffer; office?: OfficeOffer; deferred?: OfferPart[] };
export type OverlayResult = { text: string; offer: OverlayOffer | null; overLimit?: true; length?: number };
export type OverlayInput = {
  event?: string;
  effective?: Effective | null;
  injected?: Partial<RoomInjected> | null;
  officeEffective?: OfficeEffective | null;
  officeInjected?: Partial<OfficeInjected> | null;
  promptTarget?: unknown;
  promptInjected?: unknown;
  lang?: string;
};
type PartResult = { text: string; bare: string; offer: RoomOffer | PromptOffer | OfficeOffer; deferrable?: true };
type BlockOpts = { lang?: string; noAck?: boolean };

export const OVERLAY_EVENTS: OverlayEvent[] = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
// Claude Code는 additionalContext가 10,000자를 넘으면 파일로 빼고 앞 2,000자 미리보기만 준다 (hooks 문서)
// 그보다 조금 앞에서 overLimit을 붙여 /hook이 경고 로그를 남기게 한다 (PM 결정, 업무 계약 7.2)
export const OVERLAY_TEXT_WARN = 9800;
const NAME_CLIP = 40;

const langOf = (lang: string | undefined) => normalizeLang(lang) || getLang();

// 방 이름이 블록 머리말을 깨지 못하게 한다: 줄바꿈·제어 문자 → 공백, 대괄호 → 전각, 구분점(·) → 가운뎃점(・)
// (이름 검증은 rooms.js가 하지만, 여기서도 한 번 더 막는다)
export function escapeName(name: unknown): string {
  let s = String(name ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\[/g, '［').replace(/\]/g, '］')
    .replace(/[·•]/g, '・')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...s];
  if (chars.length > NAME_CLIP) s = chars.slice(0, NAME_CLIP - 1).join('') + '…';
  return s || '?';
}

// 사용자 규칙 안에 블록 머리말·구분선처럼 보이는 줄이 있으면 앞에 공백 두 칸을 붙여 무력화한다
// (저장할 때 rooms.js validateRules가 거부하지만, 예전 데이터나 우회 입력에 대비한 2차 방어)
// 추가 지시(사용자가 쓴 글)도 지시 변경 블록 안에 들어가므로 같은 규칙으로 막는다 (업무 계약 5.3)
const FAKE_LINE = /^[ \t]*(\[(오츠카레 사무소|Otsukare Jimusho)\s*·|===\s*(방 규칙|Room rules|사무소 규칙|Office rules|직업·추가 지시|Job and extra instructions))/i;
export function neutralizeRules(rules: unknown): string {
  return String(rules ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (FAKE_LINE.test(line) ? `  ${line}` : line))
    .join('\n')
    .replace(/\s+$/, '');
}

// noAck: false면 "이 안내를 받았다고…" 줄을 뺀다 (두 부분이 함께 나갈 때 끝에 한 번만 두려고). 기본값은 예전 출력 그대로
const withoutFalse = (lines: (string | false)[]) => lines.filter((x) => x !== false).join('\n');

// 잠금 목록(rooms.js locksOf의 deny 규칙) → 블록 한 줄에 넣을 문자열. 비었거나 잘못된 값은 [] (→ 줄 없음)
//  저장 때 validateLocks가 모양을 검사하지만, 줄바꿈·제어 문자는 여기서도 한 번 더 지운다
// 잠금 줄에 보이는 목록 길이(UTF-16). 고급 규칙은 30개 × 200자까지라 그대로 다 적으면 블록이 additionalContext
// 1만 자 한도(넘으면 앞 2천 자 미리보기만 간다)를 위협한다 → 앞에서부터 이만큼만 적고 "외 N개"
export const LOCKS_LIST_MAX = 600;
export function lockListOf(locks: unknown): string[] {
  if (!Array.isArray(locks)) return [];
  const out: string[] = [];
  for (const x of locks) {
    const s = typeof x === 'string' ? x.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}
function locksLine(locks: unknown, L: string): string | false {
  const list = lockListOf(locks);
  if (!list.length) return false;
  let shown = list[0].length > LOCKS_LIST_MAX ? `${list[0].slice(0, LOCKS_LIST_MAX - 1)}…` : list[0];
  let n = 1;
  while (n < list.length && shown.length + 2 + list[n].length <= LOCKS_LIST_MAX) shown += `, ${list[n++]}`;
  const more = n < list.length ? t('prompt.overlay.locksMore', { n: list.length - n }, L) : '';
  return t('prompt.overlay.locks', { list: shown + more }, L);
}

// locks: 이 방의 잠금(deny 규칙 string[]). 비었으면 잠금 줄이 없다 — 예전 출력과 바이트 동일 (업무 계약 7.2)
export function rulesBlock({ name, rev, rules, lang, noAck = true, locks = null }: BlockOpts & { name: unknown; rev: unknown; rules: unknown; locks?: unknown }): string {
  const L = langOf(lang);
  const r = Number(rev) || 0;
  return withoutFalse([
    t('prompt.overlay.rulesHead', { name: escapeName(name), rev: r }, L),
    t('prompt.overlay.rulesOnly', {}, L), // 방을 옮기면 옛 방 rev가 더 높을 수 있어 버전 범위는 적지 않는다
    t('prompt.overlay.rulesPriority', {}, L),
    t('prompt.overlay.rulesConflict', {}, L),
    t('prompt.overlay.rulesSubagent', {}, L),
    locksLine(locks, L), // 모델이 막힌 도구를 계속 시도하지 않게. 실제로 막는 것은 설정·hook 겹
    noAck && t('prompt.overlay.noAck', {}, L),
    t('prompt.overlay.rulesStart', {}, L),
    neutralizeRules(rules),
    t('prompt.overlay.rulesEnd', {}, L),
  ]);
}

export function releaseBlock({ lang, noAck = true }: BlockOpts = {}): string {
  const L = langOf(lang);
  return withoutFalse([t('prompt.overlay.releaseHead', {}, L), t('prompt.overlay.releaseBody', {}, L), noAck && t('prompt.overlay.noAck', {}, L)]);
}

// 사무소 공통 규칙 블록 (업무 계약 6.1·6.2). 방 규칙과 같은 모양, 우선순위는 방 규칙보다도 낮다
export function officeBlock({ rev, rules, lang, noAck = true }: BlockOpts & { rev: unknown; rules: unknown }): string {
  const L = langOf(lang);
  const r = Number(rev) || 0;
  return withoutFalse([
    t('prompt.overlay.officeHead', { rev: r }, L),
    t('prompt.overlay.officeOnly', {}, L),
    t('prompt.overlay.officePriority', {}, L),
    t('prompt.overlay.officeConflict', {}, L),
    t('prompt.overlay.officeSubagent', {}, L),
    noAck && t('prompt.overlay.noAck', {}, L),
    t('prompt.overlay.officeStart', {}, L),
    neutralizeRules(rules),
    t('prompt.overlay.officeEnd', {}, L),
  ]);
}

export function officeReleaseBlock({ lang, noAck = true }: BlockOpts = {}): string {
  const L = langOf(lang);
  return withoutFalse([t('prompt.overlay.officeReleaseHead', {}, L), t('prompt.overlay.officeReleaseBody', {}, L), noAck && t('prompt.overlay.noAck', {}, L)]);
}

// 직업·추가 지시 변경 블록 (업무 계약 5.3). text는 이름표 붙은 지시 본문(summon-args.js promptTextOf)을 받는다
export function promptBlock({ text, lang, noAck = true }: BlockOpts & { text?: unknown } = {}): string {
  const L = langOf(lang);
  return withoutFalse([
    t('prompt.overlay.promptHead', {}, L),
    t('prompt.overlay.promptBody', {}, L),
    t('prompt.overlay.promptPriority', {}, L),
    noAck && t('prompt.overlay.noAck', {}, L),
    t('prompt.overlay.promptStart', {}, L),
    neutralizeRules(text),
    t('prompt.overlay.promptEnd', {}, L),
  ]);
}

export function promptRevertBlock({ lang, noAck = true }: BlockOpts = {}): string {
  const L = langOf(lang);
  return withoutFalse([t('prompt.overlay.promptRevertHead', {}, L), t('prompt.overlay.promptRevertBody', {}, L), noAck && t('prompt.overlay.noAck', {}, L)]);
}

// 각 부분: null | { text, bare, offer }
//  bare: noAck 줄을 뺀 블록 (두 부분이 함께 나갈 때 씀) / offer: room 또는 prompt 한쪽 모양
const rulesResult = (effective: Effective, lang: string | undefined): PartResult => {
  // effective.locks: rooms.js effectiveOf가 잠금이 있을 때만 붙인다. same()은 rev만 보므로 잠금만 바뀌면 다시 넣지 않는다
  const args = { name: effective.name, rev: effective.rulesRev, rules: effective.rules, lang, locks: effective.locks };
  const text = rulesBlock(args);
  // offer.text(→ injected.text, SubagentStart가 그대로 씀)는 언제나 단독 방 블록
  return { text, bare: rulesBlock({ ...args, noAck: false }), offer: { roomId: effective.roomId, rulesRev: effective.rulesRev, text }, deferrable: true };
};
const releaseResult = (lang: string | undefined): PartResult => ({ text: releaseBlock({ lang }), bare: releaseBlock({ lang, noAck: false }), offer: { roomId: null, rulesRev: null, text: null } });
// promptInjected.text에는 블록 전체가 아니라 지시 본문을 남긴다(받는 지시 보기에서 그대로 보여 준다)
const promptResult = (target: PromptTarget, lang: string | undefined): PartResult => ({
  text: promptBlock({ text: target.text, lang }),
  bare: promptBlock({ text: target.text, lang, noAck: false }),
  offer: { parts: target.parts as PromptOffer['parts'], text: target.text },
  deferrable: true,
});
const revertResult = (lang: string | undefined): PartResult => ({ text: promptRevertBlock({ lang }), bare: promptRevertBlock({ lang, noAck: false }), offer: { parts: null, text: null } });

// offer.text(→ officeInjected.text, SubagentStart가 그대로 씀)는 언제나 단독 사무소 블록
const officeResult = (oe: OfficeEffective, lang: string | undefined): PartResult => {
  const args = { rev: oe.rulesRev, rules: oe.rules, lang };
  const text = officeBlock(args);
  return { text, bare: officeBlock({ ...args, noAck: false }), offer: { rulesRev: oe.rulesRev, text }, deferrable: true };
};
const officeReleaseResult = (lang: string | undefined): PartResult => ({ text: officeReleaseBlock({ lang }), bare: officeReleaseBlock({ lang, noAck: false }), offer: { rulesRev: null, text: null } });

const validTarget = (input: unknown): PromptTarget | null => {
  const v = input as { parts?: unknown; text?: unknown } | null;
  return v && typeof v === 'object' && v.parts && typeof v.parts === 'object' && typeof v.text === 'string' && v.text ? (v as PromptTarget) : null;
};

function roomPart(event: string, eff: Effective | null, inj: unknown, lang: string | undefined): PartResult | null {
  if (event === 'SessionStart') {
    // 시작·resume·compact·clear 때마다 다시 넣는다 (대화에 남은 사본을 믿지 않는다)
    if (eff) return rulesResult(eff, lang);
    return inj ? releaseResult(lang) : null;
  }
  if (same(eff, inj)) return null;
  return eff ? rulesResult(eff, lang) : releaseResult(lang);
}

// 방 규칙 2.1과 같은 규칙 (업무 계약 6.2). 빈 규칙은 rooms.js officeEffectiveOf가 null로 준다
function officePart(event: string, oe: OfficeEffective | null, oi: unknown, lang: string | undefined): PartResult | null {
  if (event === 'SessionStart') {
    if (oe) return officeResult(oe, lang);
    return oi ? officeReleaseResult(lang) : null;
  }
  if (sameOffice(oe, oi)) return null;
  return oe ? officeResult(oe, lang) : officeReleaseResult(lang);
}

// 방 규칙 2.1과 같은 규칙 (업무 계약 5.2)
function promptPart(event: string, target: PromptTarget | null, pi: unknown, lang: string | undefined): PartResult | null {
  if (event === 'SessionStart') {
    if (target) return promptResult(target, lang);
    return pi ? revertResult(lang) : null;
  }
  if (samePrompt(target, pi)) return null;
  return target ? promptResult(target, lang) : revertResult(lang);
}

// event: 'SessionStart' | 'UserPromptSubmit' | 'SubagentStart'
// effective: rooms.js effectiveOf() 결과 (null | { roomId, rulesRev, name, rules, locks? })
// injected: ack로 확인된 마지막 방 규칙 주입 (null | { roomId, rulesRev, text })
// officeEffective: rooms.js officeEffectiveOf() 결과 (null | { rulesRev, rules })
// officeInjected: ack로 확인된 마지막 사무소 규칙 주입 (null | { rulesRev, text })
// promptTarget: recorded-prompt.js promptTargetOf() 결과 (null | { parts, text })
// promptInjected: ack로 확인된 마지막 지시 변경 주입 (null | { parts, text })
// → null(빈 응답) | { text, offer }
//    text = 지시 블록 + "\n\n" + 사무소 블록 + "\n\n" + 방 블록 (있는 것만, 일반 → 구체 순서)
//           하나뿐이면 그 블록 그대로 — 사무소 규칙이 없으면 예전 출력과 바이트 동일
//           둘 이상이면 각 블록의 noAck 줄 대신 끝에 "\n\n" + noAckBoth 한 줄
//    offer = { prompt?, office?, room?, deferred? } (있는 쪽만)   SubagentStart의 offer는 null: nonce·ack 없음
//    deferred = ['office'|'room'|'prompt', …]: 길이 한도 때문에 이번에 빠진 부분 (아래 나눠 보내기)
export function overlayContext({ event, effective = null, injected = null, officeEffective = null, officeInjected = null, promptTarget = null, promptInjected = null, lang }: OverlayInput = {}): OverlayResult | null {
  const eff = effective || null;
  const inj = injected || null;
  if (event === 'SubagentStart') {
    // 부모와 같은 버전의 방 규칙을 그대로 준다. 거르지 않는다(Claude Code가 사본 유무로 판단). 서버 상태도 바꾸지 않는다
    // 사무소 규칙도 같은 방식: 확인된 사본(officeInjected.text)을 방 블록 앞에 "\n\n"으로 잇는다
    // 지시 변경은 넣지 않는다 (서브에이전트는 부모의 append 시스템 프롬프트를 받지 않는다)
    const texts = [officeInjected?.text, inj?.text].filter((x): x is string => typeof x === 'string' && !!x);
    if (!texts.length) return null;
    const text = texts.join('\n\n');
    return text.length > OVERLAY_TEXT_WARN ? { text, offer: null, overLimit: true, length: text.length } : { text, offer: null };
  }
  if (event !== 'SessionStart' && event !== 'UserPromptSubmit') return null;
  const room = roomPart(event, eff, inj, lang);
  const office = officePart(event, officeEffective || null, officeInjected || null, lang);
  const prompt = promptPart(event, validTarget(promptTarget), promptInjected || null, lang);
  type Entry = [OfferPart, PartResult];
  const all = ([['prompt', prompt], ['office', office], ['room', room]] as [OfferPart, PartResult | null][]).filter((e): e is Entry => !!e[1]);
  if (!all.length) return null;
  // 나눠 보내기 (qa D3-1, PM 결정): 방 → 사무소 → 지시 순서로 고르되, 넣으면 합친 text가 OVERLAY_TEXT_WARN을 넘는 부분은
  // 이번 응답에서 빼고 offer.deferred에 적는다. 빠진 부분은 pending으로 남아 다음 UserPromptSubmit에 간다
  //  (SessionStart면 ack 때 그 부분의 주입 상태를 null로 비운다 — dev4)
  //  - 고르는 순서: 압축 뒤 대화에 사본이 없을 수 있는 방·사무소가 먼저. 지시 변경이 빠져도 시스템 프롬프트의 예전
  //    직업·추가 지시는 남고, 도우미는 원래 지시를 받지 않는다. 사무소+방은 합계 5,000 한도라 늘 함께 들어간다
  //  - 글 순서는 그대로 지시 + 사무소 + 방 (바이트 동일)
  //  - 해제·되돌림 블록은 짧고, 비우면 다시 나갈 근거가 사라지므로 언제나 넣는다(deferrable 아님)
  //  - 처음 고른 부분은 단독으로 늘 한도 안이라 빼지 않는다
  const PICK = ['room', 'office', 'prompt'];
  const byText = (a: Entry, b: Entry) => all.indexOf(a) - all.indexOf(b);
  const picked: Entry[] = [];
  const deferred: OfferPart[] = [];
  for (const part of [...all].sort((a, b) => PICK.indexOf(a[0]) - PICK.indexOf(b[0]))) {
    const trial = [...picked, part].sort(byText);
    if (part[1].deferrable && picked.length && joinParts(trial, lang).length > OVERLAY_TEXT_WARN) deferred.push(part[0]);
    else picked.push(part);
  }
  const parts = picked.sort(byText);
  deferred.sort((a, b) => all.findIndex(([k]) => k === a) - all.findIndex(([k]) => k === b));
  const offer: OverlayOffer = {};
  for (const [k, p] of parts) (offer as Record<OfferPart, unknown>)[k] = p.offer;
  if (deferred.length) offer.deferred = deferred;
  const text = joinParts(parts, lang);
  // 안전장치 (업무 계약 7.2): additionalContext는 1만 자를 넘으면 앞 2천 자 미리보기만 간다. 자르지 않고 표시만
  if (text.length > OVERLAY_TEXT_WARN) return { text, offer, overLimit: true, length: text.length };
  return { text, offer };
}

// 하나면 그 블록 그대로. 둘 이상이면 각 블록의 noAck 줄을 빼고, 끝에 안내들을 함께 가리키는 줄을 한 번만 둔다 (qa F-4)
function joinParts(parts: [OfferPart, PartResult][], lang: string | undefined): string {
  return parts.length > 1
    ? [...parts.map(([, p]) => p.bare), t('prompt.overlay.noAckBoth', {}, langOf(lang))].join('\n\n')
    : parts[0][1].text;
}
