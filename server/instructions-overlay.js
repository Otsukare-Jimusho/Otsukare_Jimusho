// 방 규칙을 hook additionalContext로 넣을 블록을 계산한다 (기획서 v4 2.1·2.4, 업무 계약 3.2)
//  - 상태를 바꾸지 않는 순수 함수다. 서버는 이 결과의 offer를 nonce Map(inject-state.js)에 넣고,
//    ack가 오면 그때 injected를 갱신한다
//  - 문구는 public/i18n.js의 prompt.overlay.* (서버 언어로 렌더). 언어가 바뀌어도 rev가 같으면 다시 넣지 않는다
//    → 비교는 텍스트가 아니라 roomId·rulesRev로 한다 (inject-state.js same())
import { t, getLang, normalizeLang } from '../public/i18n.js';
import { same, samePrompt } from './inject-state.js';

export const OVERLAY_EVENTS = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
const NAME_CLIP = 40;

const langOf = (lang) => normalizeLang(lang) || getLang();

// 방 이름이 블록 머리말을 깨지 못하게 한다: 줄바꿈·제어 문자 → 공백, 대괄호 → 전각, 구분점(·) → 가운뎃점(・)
// (이름 검증은 rooms.js가 하지만, 여기서도 한 번 더 막는다)
export function escapeName(name) {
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
const FAKE_LINE = /^[ \t]*(\[(오츠카레 사무소|Otsukare Jimusho)\s*·|===\s*(방 규칙|Room rules|직업·추가 지시|Job and extra instructions))/i;
export function neutralizeRules(rules) {
  return String(rules ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (FAKE_LINE.test(line) ? `  ${line}` : line))
    .join('\n')
    .replace(/\s+$/, '');
}

export function rulesBlock({ name, rev, rules, lang }) {
  const L = langOf(lang);
  const r = Number(rev) || 0;
  return [
    t('prompt.overlay.rulesHead', { name: escapeName(name), rev: r }, L),
    t('prompt.overlay.rulesOnly', {}, L), // 방을 옮기면 옛 방 rev가 더 높을 수 있어 버전 범위는 적지 않는다
    t('prompt.overlay.rulesPriority', {}, L),
    t('prompt.overlay.rulesConflict', {}, L),
    t('prompt.overlay.rulesSubagent', {}, L),
    t('prompt.overlay.noAck', {}, L),
    t('prompt.overlay.rulesStart', {}, L),
    neutralizeRules(rules),
    t('prompt.overlay.rulesEnd', {}, L),
  ].join('\n');
}

export function releaseBlock({ lang } = {}) {
  const L = langOf(lang);
  return [t('prompt.overlay.releaseHead', {}, L), t('prompt.overlay.releaseBody', {}, L), t('prompt.overlay.noAck', {}, L)].join('\n');
}

// 직업·추가 지시 변경 블록 (업무 계약 5.3). text는 이름표 붙은 지시 본문(summon-args.js promptTextOf)을 받는다
export function promptBlock({ text, lang } = {}) {
  const L = langOf(lang);
  return [
    t('prompt.overlay.promptHead', {}, L),
    t('prompt.overlay.promptBody', {}, L),
    t('prompt.overlay.promptPriority', {}, L),
    t('prompt.overlay.noAck', {}, L),
    t('prompt.overlay.promptStart', {}, L),
    neutralizeRules(text),
    t('prompt.overlay.promptEnd', {}, L),
  ].join('\n');
}

export function promptRevertBlock({ lang } = {}) {
  const L = langOf(lang);
  return [t('prompt.overlay.promptRevertHead', {}, L), t('prompt.overlay.promptRevertBody', {}, L), t('prompt.overlay.noAck', {}, L)].join('\n');
}

// 각 부분: null | { text, offer } — offer는 room 또는 prompt 한쪽 모양
const rulesResult = (effective, lang) => {
  const text = rulesBlock({ name: effective.name, rev: effective.rulesRev, rules: effective.rules, lang });
  return { text, offer: { roomId: effective.roomId, rulesRev: effective.rulesRev, text } };
};
const releaseResult = (lang) => ({ text: releaseBlock({ lang }), offer: { roomId: null, rulesRev: null, text: null } });
// promptInjected.text에는 블록 전체가 아니라 지시 본문을 남긴다(받는 지시 보기에서 그대로 보여 준다)
const promptResult = (target, lang) => ({ text: promptBlock({ text: target.text, lang }), offer: { parts: target.parts, text: target.text } });
const revertResult = (lang) => ({ text: promptRevertBlock({ lang }), offer: { parts: null, text: null } });

const validTarget = (v) => (v && typeof v === 'object' && v.parts && typeof v.parts === 'object' && typeof v.text === 'string' && v.text ? v : null);

function roomPart(event, eff, inj, lang) {
  if (event === 'SessionStart') {
    // 시작·resume·compact·clear 때마다 다시 넣는다 (대화에 남은 사본을 믿지 않는다)
    if (eff) return rulesResult(eff, lang);
    return inj ? releaseResult(lang) : null;
  }
  if (same(eff, inj)) return null;
  return eff ? rulesResult(eff, lang) : releaseResult(lang);
}

// 방 규칙 2.1과 같은 규칙 (업무 계약 5.2)
function promptPart(event, target, pi, lang) {
  if (event === 'SessionStart') {
    if (target) return promptResult(target, lang);
    return pi ? revertResult(lang) : null;
  }
  if (samePrompt(target, pi)) return null;
  return target ? promptResult(target, lang) : revertResult(lang);
}

// event: 'SessionStart' | 'UserPromptSubmit' | 'SubagentStart'
// effective: rooms.js effectiveOf() 결과 (null | { roomId, rulesRev, name, rules })
// injected: ack로 확인된 마지막 방 규칙 주입 (null | { roomId, rulesRev, text })
// promptTarget: recorded-prompt.js promptTargetOf() 결과 (null | { parts, text })
// promptInjected: ack로 확인된 마지막 지시 변경 주입 (null | { parts, text })
// → null(빈 응답) | { text, offer }
//    text = 지시 블록 + "\n\n" + 방 블록 (있는 것만). 지시 변경이 없으면 방 블록만 — 예전 출력과 바이트 동일
//    offer = { room?, prompt? } (있는 쪽만)   SubagentStart의 offer는 null: nonce·ack 없음
export function overlayContext({ event, effective = null, injected = null, promptTarget = null, promptInjected = null, lang } = {}) {
  const eff = effective || null;
  const inj = injected || null;
  if (event === 'SubagentStart') {
    // 부모와 같은 버전의 방 규칙을 그대로 준다. 거르지 않는다(Claude Code가 사본 유무로 판단). 서버 상태도 바꾸지 않는다
    // 지시 변경은 넣지 않는다 (서브에이전트는 부모의 append 시스템 프롬프트를 받지 않는다)
    return typeof inj?.text === 'string' && inj.text ? { text: inj.text, offer: null } : null;
  }
  if (event !== 'SessionStart' && event !== 'UserPromptSubmit') return null;
  const room = roomPart(event, eff, inj, lang);
  const prompt = promptPart(event, validTarget(promptTarget), promptInjected || null, lang);
  if (!room && !prompt) return null;
  const offer = {};
  if (prompt) offer.prompt = prompt.offer;
  if (room) offer.room = room.offer;
  return { text: [prompt?.text, room?.text].filter(Boolean).join('\n\n'), offer };
}
