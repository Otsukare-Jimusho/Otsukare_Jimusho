// 지도 화면: 팩 ui.map 배경 위에 방 카드 격자를 그리고, 방 만들기·이름 바꾸기·삭제(되돌리기)·동료 옮기기를 한다.
//  - 1a: 초상화 → '방 옮기기 ▸' 메뉴(미리보기 줄). 1b: 끌어 놓기 + 이동 토스트(합치기, [규칙 보기] [되돌리기])
//  - 방 목록은 서버가 snapshot.rooms / {type:'rooms'}로 보내는 전체 목록(삭제된 방 포함)이다 (v4-work-plan 3.6)
//  - 확인·입력은 브라우저 confirm()/prompt() 대신 앱 안의 작은 창(#map-ask)을 쓴다
//  - 위쪽 순수 함수는 DOM을 쓰지 않아 node 테스트에서 바로 불러 쓴다 (tests/map.test.js)
import { t, getLang } from './i18n.js';
// 로비 id·방 표시 이름(로비 null → room.lobby)과 방 설정·받는 지시 보기 창은 public/room-ui.js(dev6)와 같이 쓴다
import { LOBBY_ID, roomName, openRoomSettings, openPromptView } from './room-ui.js';
// 사무소 규칙 설정 패널 openOfficeSettings()도 room-ui.js(dev6) export. 머지 전에도 깨지지 않게 이름공간으로 부른다
import * as roomUI from './room-ui.js';
import type { Room, Office as RoomOffice } from './room-ui.js';
import { templatesHtml, attachTemplates, roomTemplateList, suggestRoomName, createRoomMsg, lockNames } from './map-templates.js'; // 1b 빈 지도 템플릿 (dev2) · 2단계 방 템플릿

export { LOBBY_ID, roomName };

// 지도가 쓰는 방·동료 모양 (서버 rooms.json·agents.json에서 지도가 읽는 칸만)
export type Pos = { x: number; y: number };
export type PosLike = { x?: unknown; y?: unknown } | null | undefined;
// 방 모양은 room-ui.js의 Room에 지도 자유 배치 자리(pos)를 더한 것
export type MapAgent = { id: string; name?: string; roomId?: string | null; status?: string; hero?: unknown };
export type Move = { agentId: string; from: string; to: string };
export type MapRoom = Room & { pos?: PosLike };
export type Office = RoomOffice | null | undefined;
export type MovePreview = { here: true; keys?: undefined; name?: undefined } | { here?: undefined; keys: string[]; name?: string };
export const NAME_MAX = 20; // grapheme (server/rooms.js와 같은 규칙)

const graphemes = (s: string) => {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter().segment(s)].length;
  return [...s].length;
};

// 규칙이 있는 방 (로비에는 규칙 칸이 없다)
export const hasRules = (room: MapRoom | null | undefined) => !!room && room.id !== LOBBY_ID && !room.deletedAt && !!String(room.rules ?? '').trim();

// 살아 있는 방만, 로비를 맨 앞에 두고 order 순. 서버 목록에 로비가 없어도 로비는 항상 있다
export function liveRooms(rooms: readonly MapRoom[] | null = []): MapRoom[] {
  const list: MapRoom[] = (rooms || []).filter((r) => r && !r.deletedAt);
  if (!list.some((r) => r.id === LOBBY_ID)) list.push({ id: LOBBY_ID, name: null, order: 0 });
  return list.sort((a, b) => (a.id === LOBBY_ID ? -1 : b.id === LOBBY_ID ? 1 : (a.order ?? 0) - (b.order ?? 0)));
}

// 동료가 있는 방: 없거나, 없는 방이거나, 삭제된 방이면 로비
export function roomIdOf(agent: Partial<MapAgent> | null | undefined, rooms: readonly MapRoom[] | null = []): string {
  const id = agent?.roomId;
  return id && (rooms || []).some((r) => r.id === id && !r.deletedAt) ? id : LOBBY_ID;
}

// 방별 동료 목록 { roomId: [agent, ...] } (살아 있는 방 전부 키가 있다)
export function groupAgents<A extends MapAgent>(agents: Iterable<A>, rooms: readonly MapRoom[] | null = []): Record<string, A[]> {
  const groups: Record<string, A[]> = Object.fromEntries(liveRooms(rooms).map((r) => [r.id, []]));
  for (const a of agents) groups[roomIdOf(a, rooms)].push(a);
  return groups;
}

// 방 소속 동료(roster): 서버 rosterOf·roomIdOf와 같은 기준 — 지운 방·없는 방·roomId 없음은 로비 (기획서 11.14 R2-2-10)
//  퀘스트 참여 동료 목록 등 "이 방 동료"가 필요한 화면은 이것을 쓴다
export const roomRoster = <A extends MapAgent>(roomId: string, agents: Iterable<A> = [], rooms: readonly MapRoom[] | null = []): A[] => groupAgents(agents, rooms)[roomId] || [];

// 방에서 지금 작업 중인(status 'working') 동료 수
export const workingCount = (members: readonly { status?: string }[] = []) => members.filter((a) => a.status === 'working').length;

// 방 ⋯ 메뉴의 일괄 작업 대상: 출근 = 퇴근해 있는 동료, 퇴근 = 출근해 있는 동료, 해고 = 모두
export function roomBatchTargets<A extends { status?: string }>(members: readonly A[] = []): Record<'summon' | 'dismiss' | 'fire', A[]> {
  return {
    summon: members.filter((a) => a.status === 'offline'),
    dismiss: members.filter((a) => a.status !== 'offline'),
    fire: [...members],
  };
}

// '방 옮기기 ▸' 메뉴의 미리보기 줄 → { here } | { keys: [i18n 키...], name }
//  지금 따르는 규칙(현재 방)과 옮길 방의 규칙을 비교한다. 규칙 없는 방끼리면 "규칙 변화 없음"을 붙인다
export function movePreview(agent: Partial<MapAgent> | null | undefined, target: MapRoom, rooms: readonly MapRoom[] | null = []): MovePreview {
  const curId = roomIdOf(agent, rooms);
  if (target.id === curId) return { here: true };
  const cur = (rooms || []).find((r) => r.id === curId);
  if (hasRules(target)) return { keys: ['map.moveFollow'], name: roomName(target) };
  return { keys: hasRules(cur) ? ['map.moveNoRules'] : ['map.moveNoRules', 'map.moveNoChange'] };
}
export function movePreviewText(agent: Partial<MapAgent> | null | undefined, target: MapRoom, rooms?: readonly MapRoom[] | null) {
  const p = movePreview(agent, target, rooms);
  if (p.here) return t('map.moveHere');
  const [first, ...rest] = p.keys;
  return t(first, { name: p.name }) + rest.map((k) => ` (${t(k)})`).join('');
}

// 방 이름 검사 → null(통과) | i18n 키. 서버도 같은 규칙으로 다시 검사한다
export function nameError(name: unknown, rooms: readonly MapRoom[] | null = [], exceptId: string | null = null): string | null {
  const s = String(name ?? '').trim();
  if (!s) return 'map.errEmpty';
  if (/[\r\n#]/.test(s)) return 'map.errChars';
  if (graphemes(s) > NAME_MAX) return 'map.errLong';
  const low = s.toLocaleLowerCase();
  if (liveRooms(rooms).some((r) => r.id !== exceptId && roomName(r).toLocaleLowerCase() === low)) return 'map.errDup';
  return null;
}

// 한국어 주격 조사: 받침 있는 한글로 끝나면 '이', 숫자는 읽는 소리(영·일·삼·육·칠·팔·십은 받침), 그 밖은 '가'
const josaGa = (s: string) => {
  const last = String(s).trim().slice(-1);
  if (/\d/.test(last)) return '013678'.includes(last) ? '이' : '가';
  const c = last.charCodeAt(0);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '이' : '가';
};
// 삭제 확인창 문구 (v4-final 4.4). 동료가 없거나 규칙이 없으면 해당 문장을 뺀다
export function deleteConfirmText(room: MapRoom, members: readonly { name?: string }[]) {
  const name = roomName(room);
  if (!members.length) return t('map.deleteConfirmEmpty', { name });
  const names = members.map((a) => a.name).join(', ');
  const who = getLang() === 'ko' ? names + josaGa(names) : names;
  return t(hasRules(room) ? 'map.deleteConfirm' : 'map.deleteConfirmMove', { name, who });
}

// ───────── 방 순서 바꾸기 (2단계) ─────────
// 서버 reorderRooms {ids}에 보낼 목록: 로비를 뺀 살아 있는 방 전체, 지금 순서대로 (로비는 항상 맨 앞)
export const orderIds = (rooms: readonly MapRoom[] | null = []) => liveRooms(rooms).filter((r) => r.id !== LOBBY_ID).map((r) => r.id);
// ⋯ 앞으로(-1)/뒤로(+1). 끝이라 못 옮기면 null
export function shiftRoom(rooms: readonly MapRoom[] | null, roomId: string, delta: number) {
  const ids = orderIds(rooms);
  const i = ids.indexOf(roomId), j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return null;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return ids;
}
// 끌어 놓기: roomId를 targetId 앞(after=false) 또는 뒤에 놓는다. 로비 위에 놓으면 맨 앞. 순서가 그대로면 null
export function placeRoom(rooms: readonly MapRoom[] | null, roomId: string, targetId: string, after = false) {
  const before = orderIds(rooms);
  if (!before.includes(roomId) || roomId === targetId) return null;
  const ids = before.filter((id) => id !== roomId);
  let at = targetId === LOBBY_ID ? 0 : ids.indexOf(targetId);
  if (at < 0) return null;
  if (after && targetId !== LOBBY_ID) at += 1;
  ids.splice(at, 0, roomId);
  return ids.join('\n') === before.join('\n') ? null : ids;
}

// ───────── 지도 자유 배치 (3단계, v4-work-plan 7.1) ─────────
//  mapLayout 'grid'|'free'는 모든 탭이 공유(서버 rooms.json). 방(로비 포함)·사무소 카드 pos {x, y}는 지도 영역 비율 0~1
//  x·y는 카드가 영역 밖으로 나가지 않는 범위의 비율이다: left = (영역 폭 − 카드 폭)·x, top = (영역 높이 − 머리 높이)·y
//  세로 기준(영역 높이)은 폭과 무관한 고정값 VIRTUAL_H = 1680px (qa D5-2): 카드 높이가 px로 고정이라, 세로 기준이 폭에 비례하면
//  다른 폭(다른 탭·창 크기)에서 같은 pos가 겹친다. 가로는 폭 비율 + 카드 폭 clamp(cardWidth) — 카드 폭도 폭에 비례해 겹치지 않는다.
//  실제 캔버스 높이는 가장 아래 카드에 맞춰 늘어난다(스크롤)
export const FREE_MIN_WIDTH = 720; // 이보다 좁은 화면은 자유 배치여도 격자로 보여 준다 (pos는 그대로)
export const OFFICE_ID = 'office';
export const FREE_HEAD = 64; // y=1이어도 카드 머리(손잡이)는 영역 안에 보이게 남기는 높이(px)
export const baseHeight = (areaW: number) => Math.max(560, Math.round(areaW * 2 / 3)); // 화면에 보이는 지도 한 장 (지도 그림과 같은 3:2)
export const VIRTUAL_H = 1680; // = 3 × 560
export const virtualHeight = (_areaW?: number) => VIRTUAL_H; // 폭은 받지만 쓰지 않는다 (qa D5-2)
// 자유 배치 카드 폭: 고정(style.css .map-canvas --card-w와 같은 값). 폭에 따라 카드 폭이 바뀌면 줄바꿈으로 높이가 달라져
//  한 폭에서 겹치지 않게 놓은 자리가 다른 폭에서 겹친다(qa D5-2). 가장 좁은 자유 배치 영역(창 720px → 약 554px)에서도
//  세 칸 + 간격이 들어가는 폭
export const FREE_CARD_W = 172;
export const cardWidth = (_areaW?: number) => FREE_CARD_W;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
// pos 정리: 숫자가 아니면 null, 0~1로 자르고 소수 3자리
export function clampPos(pos: PosLike): Pos | null {
  const x = Number(pos?.x), y = Number(pos?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: round3(Math.min(1, Math.max(0, x))), y: round3(Math.min(1, Math.max(0, y))) };
}
export const samePos = (a: Pos | null | undefined, b: Pos | null | undefined) => !!a && !!b && a.x === b.x && a.y === b.y;
export const isFreeLayout = (layout: string | null | undefined, width: number) => layout === 'free' && width >= FREE_MIN_WIDTH;
// 카드 자리 정하기. items: [{ id, w, h, pos|null, center? }] (w·h는 실제 카드 크기 px)
//  pos가 있는 카드는 그 자리. pos가 없는 카드는 위에서부터 읽는 순서로 훑어(세 칸: 왼쪽·가운데·오른쪽, 사무소는 가운데 먼저)
//  이미 놓인 카드와 gap 이상 떨어진 첫 빈자리에 놓는다. 끝까지 없으면 맨 아래 왼쪽
//  → Map(id → { left, top, pos })
export type CardItem = { id: string; w: number; h: number; pos: PosLike; center?: boolean };
export type Placed = { left: number; top: number; pos: Pos };
export function placeCards({ areaW, areaH, items, step = 20, gap = 16 }: { areaW: number; areaH: number; items: readonly CardItem[]; step?: number; gap?: number }): Map<string, Placed> {
  const out = new Map<string, Placed>(), boxes: { l: number; t: number; w: number; h: number }[] = [];
  const maxTop = Math.max(0, areaH - FREE_HEAD);
  const put = (it: CardItem, pos: Pos) => {
    const px = pxFromPos(pos, { cardW: it.w, areaW, areaH });
    out.set(it.id, { ...px, pos });
    boxes.push({ l: px.left, t: px.top, w: it.w, h: it.h });
  };
  for (const it of items) { const p = clampPos(it.pos); if (p) put(it, p); }
  const hit = (l: number, t: number, w: number, h: number) => boxes.some((b) => l < b.l + b.w + gap && b.l < l + w + gap && t < b.t + b.h + gap && b.t < t + h + gap);
  for (const it of items) {
    if (clampPos(it.pos)) continue;
    const span = Math.max(0, areaW - it.w);
    const cols = it.center ? [0.5, 0, 1] : [0, 0.5, 1];
    let spot: { left: number; top: number } | null = null;
    for (let t = 0; t <= maxTop && !spot; t += step) {
      for (const c of cols) if (!hit(span * c, t, it.w, it.h)) { spot = { left: span * c, top: t }; break; }
    }
    put(it, posFromPx({ ...(spot || { left: 0, top: maxTop }), cardW: it.w, areaW, areaH })!); // 숫자만 넣으므로 null이 아니다
  }
  return out;
}
// 끌어 놓은 카드의 화면 위치(px, 영역 기준) → pos
export function posFromPx({ left, top, cardW, areaW, areaH }: { left: number; top: number; cardW: number; areaW: number; areaH: number }) {
  const w = Math.max(1, areaW - cardW), h = Math.max(1, areaH - FREE_HEAD);
  return clampPos({ x: left / w, y: top / h });
}
// pos → 화면 위치(px). posFromPx의 반대
export function pxFromPos(pos: Pos, { cardW, areaW, areaH }: { cardW: number; areaW: number; areaH: number }) {
  return { left: Math.max(0, areaW - cardW) * pos.x, top: Math.max(0, areaH - FREE_HEAD) * pos.y };
}
// 키보드: 화살표 1%, Shift 5%. 그 밖의 키면 null
export function nudgePos(pos: PosLike, key: string, shift = false) {
  const d = shift ? 0.05 : 0.01;
  const v = ({ ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] } as Record<string, [number, number]>)[key];
  if (!v) return null;
  const p = clampPos(pos) || { x: 0, y: 0 };
  return clampPos({ x: p.x + v[0], y: p.y + v[1] });
}
// 카드 🔒 표시: 잠금 개수(프리셋 + 직접 쓴 규칙). 로비·지운 방·잠금 없음 → 0
export function lockCount(room: MapRoom | null | undefined) {
  if (!room || room.id === LOBBY_ID || room.deletedAt) return 0;
  const l = room.locks || {};
  return (Array.isArray(l.presets) ? l.presets.length : 0) + (Array.isArray(l.rules) ? l.rules.length : 0);
}

// ───────── 사무소 규칙 카드 (2단계) ─────────
// office: null | { rules, rulesRev, … } (snapshot.office / {type:'office'}) → 카드에 보일 요약
export function officeSummary(office: Office): { has: false; rev?: undefined; preview?: undefined; lines?: undefined } | { has: true; rev: number | null; preview: string; lines: number } {
  const rules = String(office?.rules ?? '').trim();
  if (!rules) return { has: false };
  const first = rules.split('\n').find((l) => l.trim())?.trim() || '';
  const chars = [...first];
  return { has: true, rev: office!.rulesRev ?? null, preview: chars.length > 60 ? chars.slice(0, 60).join('') + '…' : first, lines: rules.split('\n').filter((l) => l.trim()).length };
}

// ───────── 이동 토스트 (1b) ─────────
// 토스트가 떠 있는 동안 이어진 이동은 한 묶음으로 합친다. batch: [{ agentId, from, to }]
//  같은 동료를 또 옮기면 처음 방(from)은 두고 to만 바꾸고, 처음 방으로 돌아오면 묶음에서 뺀다
export function mergeMoves(batch: readonly Move[], move: Move): Move[] {
  const out = batch.map((m) => ({ ...m }));
  const i = out.findIndex((m) => m.agentId === move.agentId);
  if (i < 0) {
    if (move.from !== move.to) out.push({ agentId: move.agentId, from: move.from, to: move.to });
    return out;
  }
  out[i].to = move.to;
  if (out[i].to === out[i].from) out.splice(i, 1);
  return out;
}
// 되돌리기로 보낼 moveAgent 목록. 처음 방이 그사이 지워졌으면 로비로 보낸다
export function undoMoves(batch: readonly Move[], rooms: readonly MapRoom[] | null = []) {
  const alive = (id: string) => id === LOBBY_ID || (rooms || []).some((r) => r.id === id && !r.deletedAt);
  return batch.map((m) => ({ id: m.agentId, roomId: alive(m.from) ? m.from : LOBBY_ID }));
}
// [규칙 보기]로 열 방: 가장 최근에 규칙 있는 방으로 옮긴 이동의 방. 없으면 null(버튼을 숨긴다)
export function rulesRoomOf(batch: readonly Move[], rooms: readonly MapRoom[] | null = []) {
  for (let i = batch.length - 1; i >= 0; i--) {
    const r = liveRooms(rooms).find((x) => x.id === batch[i].to);
    if (hasRules(r)) return r!.id;
  }
  return null;
}
// 토스트 문구. agents: Map(id → agent). 한 명이면 미리보기 줄까지, 여러 명이면 "이름 → 방" 목록
export function moveToastText(batch: readonly Move[], agents: Map<string, MapAgent>, rooms: readonly MapRoom[] | null = []) {
  const live = batch.filter((m) => agents.has(m.agentId));
  const roomOf = (id: string): MapRoom => liveRooms(rooms).find((r) => r.id === id) || { id: LOBBY_ID, name: null };
  if (live.length === 1) {
    const [m] = live;
    const to = roomOf(m.to);
    // 옮기기 전 자리 기준의 미리보기 (지금 상태로 계산하면 '지금 있는 방'이 되므로)
    return t('map.movedOne', { name: agents.get(m.agentId)!.name, room: roomName(to), preview: movePreviewText({ roomId: m.from }, to, rooms) });
  }
  return t('map.movedMany', { count: live.length, list: live.map((m) => `${agents.get(m.agentId)!.name} → ${roomName(roomOf(m.to))}`).join(', ') });
}

// ───────── 화면 ─────────
// deps: { send, getAgents():Map, getRooms():[], portraitImg(hero,alt), heroName(hero), statusOf(agent)→{color,label},
//         openHire(roomId), isConnected(), getOffice()?, getRoomTemplates()?, toast(text)?,
//         퀘스트 게시판(기획서 6.1·6.8 — 없으면 예전 지도 그대로):
//         getQuestMap()? → { enabled, settings, byRoom, post(roomId) → { off, reasonKey?, params? } }
//           enabled: 퀘스트 기능 켬 → 방 메뉴 `📜 퀘스트 게시판에 의뢰`·방 카드 배지. 꺼지면 둘 다 숨김
//           settings: 사무소 카드에 `⚙ 게시판 설정` 진입을 보일지(새 서버면 꺼져 있어도 true — 창이 읽기 전용 안내)
//           byRoom: alerts.js countAlerts().byRoom
//           board: { mode, model } 게시판 설정 요약(방 만들기 안내 A-17) · activeQuests(roomId) → 활성 퀘스트 수(방 삭제 확인 E13)
//         postQuest(roomId)? — 지도를 닫은 뒤 부른다(방 필터 → 📜 보기 → 입력칸), openBoardSettings()? }
export type RoomAlerts = { questBlocked: number; questReview: number; questWarn: number; boardAlert: boolean; boardStopped: boolean };
export type QuestMap = {
  enabled?: boolean; settings?: boolean; byRoom?: Record<string, RoomAlerts | undefined>;
  board?: { mode?: string; model?: string };
  activeQuests?(roomId: string): number;
  post?(roomId: string): { off: boolean; reasonKey?: string; params?: Record<string, unknown> };
};
export type MapLayout = { layout?: string; officePos?: PosLike };
// 방 만들기 메시지 (map-templates.js createRoomMsg + requestId)
export type CreateMsg = { type: string; name: string; defaultCwd?: string | null; requestId?: string; [k: string]: unknown };
// 메서드 모양으로 둔다: app.js가 넘기는 함수의 매개변수 타입이 조금 달라도 받는다
export type MapDeps = {
  send(msg: { type: string; [k: string]: unknown }): boolean;
  getAgents(): Map<string, MapAgent>;
  getRooms(): MapRoom[] | null | undefined;
  portraitImg(hero: unknown, alt: string): string;
  heroName?(hero: unknown): string;
  statusOf(agent: MapAgent): { color: string; label: string };
  openHire(roomId: string): void;
  isConnected(): boolean;
  getOffice?(): Office;
  getRoomTemplates?(): unknown[] | null | undefined;
  getLayout?(): MapLayout | null | undefined;
  toast?(text: string): void;
  goRoom?(roomId: string): boolean | void;
  roomBatch?(kind: string, list: MapAgent[], roomName: string): void;
  getQuestMap?(): QuestMap | null | undefined;
  postQuest?(roomId: string): void;
  openBoardSettings?(): void;
};
type MenuSpec = { kind: 'room'; roomId: string } | { kind: 'agent'; agentId: string };
type AskSpec = { kind: 'create' | 'rename' | 'delete' | 'cwdRetry'; roomId?: string; msg?: CreateMsg; src?: string; tplId?: string | null; prefill?: string };
type Toast = { kind: 'msg' | 'delete' | 'move'; text?: string; roomId?: string; batch?: Move[]; left: number; deadline?: number; timer?: ReturnType<typeof setTimeout> };
// innerHTML을 같은 값으로 다시 쓰지 않으려고 마지막으로 그린 HTML을 노드에 적어 둔다
type Rendered<E extends HTMLElement = HTMLElement> = E & { renderedHTML?: string };
// 이벤트 대상은 이 지도 안의 요소다 (closest를 쓰려고 Element로 본다)
type On<E extends Event> = E & { target: Element };
// closest('[data-x]')로 찾은 요소: 선택자가 속성을 보장하므로 dataset.x는 문자열이다
type WithData<K extends string, E extends HTMLElement = HTMLElement> = E & { dataset: Record<K, string> };

export function createMap(deps: MapDeps) {
  const $ = <E extends HTMLElement = HTMLElement>(s: string) => document.querySelector<E>(s)!;
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
  const dialog = $<HTMLDialogElement>('#map-dialog'), body = $<Rendered>('#map-body'), menu = $<Rendered>('#map-menu'), ask = $<HTMLDialogElement>('#map-ask'), toastEl = $<Rendered>('#map-toast');
  // menu: null | { kind:'room', roomId } | { kind:'agent', agentId }
  const ui: { menu: MenuSpec | null; anchor: Element | null; ask: AskSpec | null; toast: Toast | null; lastCreate: CreateMsg | null; free?: boolean } = { menu: null, anchor: null, ask: null, toast: null, lastCreate: null };

  const rooms = () => deps.getRooms() || [];
  const agents = () => [...deps.getAgents().values()];
  const findRoom = (id: string | null | undefined) => liveRooms(rooms()).find((r) => r.id === id);
  const FOCUS_KEYS = ['data-map-agent', 'data-map-room-menu', 'data-map-room-grip', 'data-map-hire', 'data-map-create', 'data-map-template', 'data-map-office'];
  const office = () => deps.getOffice?.() ?? null;
  const userTemplates = () => deps.getRoomTemplates?.() || [];
  const layout = () => deps.getLayout?.() || { layout: 'grid', officePos: null };

  function open() { dialog.showModal(); render(); body.scrollTop = 0; }
  function close() { closeMenu(); dialog.close(); }

  function render() {
    if (!dialog.open) return;
    const list = liveRooms(rooms());
    const groups = groupAgents(agents(), rooms());
    const online = deps.isConnected() ? '' : ' disabled';
    const lay = layout();
    const free = isFreeLayout(lay.layout, innerWidth);
    ui.free = free;
    // 자유 배치: 카드 위치는 CSS 변수 --x·--y(pos 비율)로 준다. 끄는 중인 카드는 손가락 자리(px)를 그대로 둔다
    // pos가 없는 카드는 data-auto로 그리고, 그린 뒤 실제 크기를 재서 빈자리에 놓는다(layoutFree)
    const posStyle = (id: string) => {
      if (!free) return '';
      if (fdrag.on && fdrag.id === id) return ` style="left:${fdrag.left}px;top:${fdrag.top}px"`;
      const pos = shownPos(id);
      return pos ? ` style="--x:${pos.x};--y:${pos.y}"` : ' data-auto';
    };
    const gripHtml = (id: string, name: string) => {
      const label = esc(t(free ? 'map.layoutGripLabel' : 'map.gripLabel', { name }));
      return `<button type="button" class="room-grip" data-map-room-grip="${esc(id)}" aria-label="${label}" title="${label}"${online}>${free ? '✥' : '⠿'}</button>`;
    };
    const cards = list.map((r, index) => {
      const members = groups[r.id];
      const lobby = r.id === LOBBY_ID, name = roomName(r);
      const full = !lobby && members.length >= roomUI.ROOM_AGENTS_MAX; // 가득 찬 방은 ＋ 고용을 막는다 (서버 room.err.full)
      const people = members.map((a) => {
        const st = deps.statusOf(a);
        const label = esc(t('map.portraitLabel', { name: a.name, status: st.label }));
        return `<button type="button" class="map-agent${a.status === 'offline' ? ' off' : ''}${a.status === 'working' ? ' working' : ''}" data-map-agent="${esc(a.id)}" title="${label}" aria-label="${label}" aria-haspopup="menu">`
          + `<span class="map-portrait">${deps.portraitImg(a.hero, '')}</span><i class="dot" style="background:${st.color}"></i><span class="map-agent-name">${esc(a.name)}</span></button>`;
      }).join('');
      // 손잡이: 격자에서는 순서(로비 제외), 자유 배치에서는 위치(로비 포함)
      const grip = lobby && !free ? '' : gripHtml(r.id, name);
      const locks = lockCount(r);
      const lockLabel = locks ? esc(t('map.layoutLocks', { count: locks })) : '';
      const working = workingCount(members); // 방 머리에 작업 중 인원 (⚔️ n)
      const workingLabel = working ? esc(t('map.workingCount', { count: working })) : '';
      return `<section class="room-card${lobby ? ' lobby' : ''}" data-room="${esc(r.id)}" aria-label="${esc(name)}" title="${esc(t('map.goRoomHint', { name }))}"${posStyle(r.id)}>
        <header class="room-head">
          ${grip}<h3 class="room-name">${esc(name)}</h3>
          ${hasRules(r) ? `<span class="room-rules" title="${esc(t('map.rulesBadge'))}" aria-label="${esc(t('map.rulesBadge'))}">📏</span>` : ''}
          ${locks ? `<span class="room-locks" title="${lockLabel}" aria-label="${lockLabel}">🔒${locks}</span>` : ''}
          ${working ? `<span class="room-working" title="${workingLabel}" aria-label="${workingLabel}">⚔️${working}</span>` : ''}
          ${questBadges(r.id)}
          <span class="room-count">${esc(t('map.members', { count: members.length }))}</span>
          <button type="button" class="btn small room-more" data-map-room-menu="${esc(r.id)}" aria-haspopup="menu" aria-label="${esc(t('map.roomMenu', { name }))}" title="${esc(t('map.roomMenu', { name }))}">⋯</button>
        </header>
        <div class="room-people">${people || `<p class="room-empty">${esc(t('map.emptyRoom'))}</p>`}</div>
        <button type="button" class="btn small room-hire" data-map-hire="${esc(r.id)}"${full ? ` disabled title="${esc(t('room.err.full', { max: roomUI.ROOM_AGENTS_MAX }))}"` : online}>${esc(t('map.hireHere'))}</button>
      </section>`;
    }).join('');
    const intro = list.length === 1 ? `<p class="map-intro">${esc(t('map.lobbyOnly'))}${templatesHtml(esc, online)}</p>` : '';
    // 배치 버튼: 격자면 "자유 배치", 자유면 "격자로 정리". 자유인데 좁은 화면이면 격자로 보인다는 안내
    const toggle = `<button type="button" class="btn small" data-map-layout="${lay.layout === 'free' ? 'grid' : 'free'}"${online}>${esc(t(lay.layout === 'free' ? 'map.layoutGrid' : 'map.layoutFree'))}</button>`;
    const narrow = lay.layout === 'free' && !free ? `<span class="map-layout-note">${esc(t('map.layoutNarrow'))}</span>` : '';
    const tools = `<div class="map-tools"><button type="button" class="btn small primary" data-map-create${online}>${esc(t('map.newRoom'))}</button>${toggle}${narrow}</div>`;
    const html = free
      ? `${tools}${intro}<div class="map-canvas">${officeHtml(free, posStyle(OFFICE_ID), gripHtml)}${cards}</div>`
      : `${tools}${officeHtml(false, '', gripHtml)}${intro}<div class="map-grid">${cards}</div>`;
    body.classList.toggle('map-free', free);
    if (body.renderedHTML !== html) {
      // 다시 그리면 버튼 노드가 바뀌어 초점이 사라진다 → 같은 data 속성의 버튼으로 초점을 옮긴다 (동료가 다른 방으로 옮겨져도 따라간다)
      const f = document.activeElement && body.contains(document.activeElement) ? document.activeElement : null;
      const key = f && FOCUS_KEYS.find((k) => f.hasAttribute(k));
      const sel = key && `[${key}${f.getAttribute(key) ? `="${CSS.escape(f.getAttribute(key)!)}"` : ''}]`;
      const scroll = body.scrollTop;
      body.innerHTML = html; body.renderedHTML = html;
      if (free) layoutFree(); // 스크롤 복원 전에 캔버스 높이를 맞춘다
      if (sel) body.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
      body.scrollTop = scroll;
    }
    // 열린 메뉴·입력 창의 대상이 사라졌으면 닫고, 아니면 내용을 새로 그린다 (다른 탭의 변경도 rooms 방송이 덮어쓴다)
    if (ui.menu) renderMenu();
    if (ui.ask?.roomId && !findRoom(ui.ask.roomId)) ask.close();
    if (ui.ask?.kind === 'create') renderTemplatePick();
    if (rdrag.on) markReorder();
    if (ui.toast) drawToast(); // 이름·방 이름·언어가 바뀌면 토스트 문구도 따라간다
    if (drag.on) { if (deps.getAgents().has(drag.id!)) markDrag(); else endDrag(); }
  }

  // 지도 맨 위 사무소 규칙 카드 (누르면 room-ui.js의 사무소 규칙 설정)
  //  자유 배치에서는 위치 손잡이를 달고(카드 안 버튼과 겹치지 않게 형제로 둔다) 지도 영역 안에 놓는다
  function officeHtml(free: boolean, style: string, gripHtml: (id: string, name: string) => string) {
    const o = officeSummary(office());
    const state = o.has ? t('map.officeRev', { rev: o.rev ?? '?', count: o.lines }) : t('map.officeNone');
    const label = esc(t('map.officeLabel', { state }));
    return `<section class="office-card${o.has ? ' has' : ''}" data-room="${OFFICE_ID}"${style}>`
      + (free ? gripHtml(OFFICE_ID, t('map.officeTitle')) : '')
      + `<button type="button" class="office-open" data-map-office aria-label="${label}" title="${label}">`
      + `<span class="office-head"><b class="office-title">${esc(t('map.officeTitle'))}</b><span class="office-state">${esc(state)}</span></span>`
      + `<span class="office-text">${esc(o.has ? o.preview : t('map.officeEmpty'))}</span>`
      + `<span class="office-hint">${esc(t('map.officeHint'))}</span></button>`
      + (questMap()?.settings && deps.openBoardSettings ? `<button type="button" class="btn small office-boards" data-map-board-settings title="${esc(t('qb.shell.officeBoardsLabel'))}">${esc(t('qb.shell.officeBoards'))}</button>` : '')
      + '</section>';
  }

  // ───────── 팝업 메뉴 (⋯ / 초상화 → 방 옮기기 ▸) ─────────
  function openMenu(spec: MenuSpec, anchor: Element) {
    ui.menu = spec; ui.anchor = anchor;
    renderMenu();
    if (!ui.menu) return;
    menu.hidden = false;
    place();
    menu.querySelector<HTMLElement>('button:not([disabled])')?.focus();
  }
  function closeMenu() {
    if (!ui.menu) return;
    ui.menu = null; menu.hidden = true; menu.innerHTML = ''; menu.renderedHTML = '';
    ui.anchor = null;
  }
  // 메뉴를 누른 버튼 아래에 붙이고, 화면 밖으로 나가면 안쪽으로 당긴다
  // 메뉴를 연 버튼 (다시 그려져 노드가 바뀌었어도 data 속성으로 다시 찾는다)
  const anchorOf = (spec: MenuSpec | null) => (!spec ? null : spec.kind === 'room' ? body.querySelector<HTMLElement>(`[data-map-room-menu="${CSS.escape(spec.roomId)}"]`)
    : body.querySelector<HTMLElement>(`[data-map-agent="${CSS.escape(spec.agentId)}"]`));
  function place() {
    const r = (anchorOf(ui.menu) || ui.anchor)?.getBoundingClientRect();
    if (!r) return;
    const m = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - m.width - 8));
    const top = r.bottom + 4 + m.height > innerHeight - 8 ? Math.max(8, r.top - 4 - m.height) : r.bottom + 4;
    menu.style.left = `${left}px`; menu.style.top = `${top}px`;
  }
  // `📜 퀘스트 게시판에 의뢰` (6.1): 동료 0명이어도 누를 수 있다. 못 누르면 이유를 함께. 기능이 꺼져 있으면 항목 자체를 숨긴다
  const questMap = () => { try { return deps.getQuestMap?.() || null; } catch { return null; } };
  function postItem(roomId: string) {
    const q = questMap();
    if (!q?.enabled) return '';
    const st: { off?: boolean; reasonKey?: string; params?: Record<string, unknown> } = q.post?.(roomId) || {};
    const off = !!st.off;
    const why = off && st.reasonKey ? t(st.reasonKey, st.params) : '';
    return `<button type="button" role="menuitem" class="map-menu-item quest-post" data-map-act="post"${off ? ` disabled title="${esc(why)}"` : ''}>${esc(t('qb.shell.mapPost'))}${why ? `<small class="map-menu-why">${esc(why)}</small>` : ''}</button>`;
  }
  // 방 카드 배지 (6.1 표 마지막 열): 📜❗ 결정 필요·카드 ❗ / 📜▤ 검토 대기 / 📜🔴 게시판 확인 대기·정지
  function questBadges(roomId: string) {
    const q = questMap();
    const b = q?.enabled ? q.byRoom?.[roomId] : null;
    if (!b) return '';
    const badge = (cls: string, text: string, key: string, params?: Record<string, unknown>) => `<span class="room-quest ${cls}" title="${esc(t(key, params))}" aria-label="${esc(t(key, params))}">${text}</span>`;
    const html = (b.questBlocked + b.questWarn ? badge('blocked', '📜❗', 'qb.shell.badgeBlocked', { count: b.questBlocked + b.questWarn }) : '')
      + (b.questReview ? badge('review', '📜▤', 'qb.shell.badgeReview', { count: b.questReview }) : '')
      + (b.boardAlert || b.boardStopped ? badge('board', '📜🔴', b.boardAlert ? 'qb.shell.badgeBoard' : 'qb.shell.badgeBoardStopped') : '');
    return html ? `<span class="room-quests">${html}</span>` : '';
  }

  function renderMenu() {
    const spec = ui.menu!; // 메뉴가 열려 있을 때만 부른다
    let html = '';
    if (spec.kind === 'room') {
      const r = findRoom(spec.roomId);
      if (!r) return closeMenu();
      const item = (act: string, key: string, cls = '', off = false, params?: Record<string, unknown>) => `<button type="button" role="menuitem" class="map-menu-item ${cls}" data-map-act="${act}"${off ? ' disabled' : ''}>${esc(t(key, params))}</button>`;
      const all = rooms(), members = groupAgents(agents(), all)[r.id] || [];
      const sep = '<hr class="map-menu-sep">';
      const batch = roomBatchTargets(members);
      const batchItem = (kind: 'summon' | 'dismiss' | 'fire', key: string, cls = '') => item(`batch-${kind}`, key, cls, !batch[kind].length, { count: batch[kind].length });
      html = item('rename', 'map.rename') + (r.id === LOBBY_ID ? '' : item('settings', 'map.settings'))
        + postItem(r.id)
        + sep + batchItem('summon', 'map.summonRoom') + batchItem('dismiss', 'map.dismissRoom') + batchItem('fire', 'map.fireRoom', 'danger')
        + (r.id === LOBBY_ID ? '' : sep + item('forward', 'map.moveForward', '', !shiftRoom(all, r.id, -1)) + item('back', 'map.moveBack', '', !shiftRoom(all, r.id, 1))
          + sep + item('delete', 'map.delete', 'danger'));
    } else {
      const a = deps.getAgents().get(spec.agentId);
      if (!a) return closeMenu();
      const all = rooms();
      html = `<p class="map-menu-title">${esc(a.name)} · ${esc(t('map.moveTitle'))}</p>` + liveRooms(all).map((r) => {
        const here = roomIdOf(a, all) === r.id;
        const full = !here && roomUI.roomIsFull(r.id, all, deps.getAgents().values());
        return `<button type="button" role="menuitem" class="map-menu-item move${here ? ' here' : ''}" data-map-move="${esc(r.id)}"${here ? ' disabled aria-current="true"' : full ? ' disabled' : ''}>`
          + `<span class="move-name">${hasRules(r) ? '📏 ' : ''}${esc(roomName(r))}</span><small class="move-preview">${esc(full ? t('map.roomFull', { max: roomUI.ROOM_AGENTS_MAX }) : movePreviewText(a, r, all))}</small></button>`;
      }).join('')
        + `<hr class="map-menu-sep"><button type="button" role="menuitem" class="map-menu-item" data-map-prompt="${esc(a.id)}">${esc(t('map.viewPrompt'))}</button>`;
    }
    if (menu.renderedHTML !== html) {
      const focused = document.activeElement && menu.contains(document.activeElement) ? [...menu.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement) : -1;
      menu.innerHTML = html; menu.renderedHTML = html;
      if (focused >= 0) menu.querySelectorAll('button')[focused]?.focus();
    }
  }

  // ───────── 앱 안 입력·확인 창 (#map-ask) ─────────
  // spec: { kind:'create'|'rename'|'delete'|'cwdRetry', roomId?, msg? }
  //  cwdRetry: 템플릿의 기본 폴더가 사라져 createRoom이 room.err.cwdInvalid로 거부됐을 때 "폴더 없이 만들까요?"
  function openAsk(spec: AskSpec) {
    ui.ask = spec;
    const r = spec.roomId ? findRoom(spec.roomId) : undefined;
    const input = $<HTMLInputElement>('#map-ask-name'), err = $('#map-ask-error');
    const del = spec.kind === 'delete', retry = spec.kind === 'cwdRetry', confirmOnly = del || retry;
    const title = { delete: 'map.deleteTitle', create: 'map.createTitle', rename: 'map.renameTitle', cwdRetry: 'map.cwdRetryTitle' }[spec.kind];
    $('#map-ask-title').textContent = t(title);
    $('#map-ask-text').textContent = del ? deleteConfirmText(r!, groupAgents(agents(), rooms())[r!.id])
      : retry ? t('map.cwdRetryText', { name: spec.msg!.name, path: spec.msg!.defaultCwd })
        : spec.kind === 'create' ? t('map.nameHint') : '';
    $('#map-ask-text').hidden = !$('#map-ask-text').textContent;
    renderAskBoard(spec, r);
    $('#map-ask-field').hidden = confirmOnly;
    input.value = spec.kind === 'rename' ? roomName(r) : '';
    input.required = !confirmOnly;
    err.textContent = '';
    const ok = $('#map-ask-ok');
    ok.textContent = t(del ? 'map.deleteOk' : retry ? 'map.cwdRetryOk' : spec.kind === 'create' ? 'map.create' : 'map.save');
    ok.classList.toggle('danger', del); ok.classList.toggle('primary', !del);
    // 만들기: "빈 방 / 템플릿에서" (템플릿은 이름·규칙·기본 폴더를 채운다)
    $('#map-ask-source').hidden = spec.kind !== 'create';
    if (spec.kind === 'create') {
      spec.src = 'blank'; spec.tplId = null; spec.prefill = '';
      for (const el of document.querySelectorAll<HTMLInputElement>('input[name="map-ask-src"]')) el.checked = el.value === 'blank';
      renderTemplatePick();
    } else $('#map-ask-tpl').hidden = true;
    ask.showModal();
    (del ? $('#map-ask-cancel') : retry ? ok : input).focus();
    if (!confirmOnly) input.select();
  }
  // 퀘스트 게시판 안내 한 줄 (index.html은 dev7 소유라 자리를 여기서 만든다)
  //  만들기(A-17): "이 방의 게시판 담당이 상주해요 · 모델 opus · [설정]" / 지우기(E13): 활성 퀘스트 n건은 취소된다
  function renderAskBoard(spec: AskSpec, r: MapRoom | undefined) {
    let el = $('#map-ask-board');
    if (!el) {
      el = document.createElement('p');
      el.id = 'map-ask-board'; el.className = 'hint map-ask-board';
      $('#map-ask-text').after(el);
      el.addEventListener('click', (e) => { if ((e.target as Element).closest('[data-map-ask-board-settings]')) deps.openBoardSettings?.(); });
    }
    const q = questMap();
    let html = '';
    if (q?.enabled && spec.kind === 'create') {
      const b: NonNullable<QuestMap['board']> = q.board || {};
      const model = !b.model ? 'opus' : b.model === 'default' ? t('qb.shell.bsModelDefault') : b.model; // 'default'는 설정 창과 같은 라벨로
      html = esc(t(b.mode === 'onDemand' ? 'qb.shell.newRoomBoardOnDemand' : 'qb.shell.newRoomBoardAlways', { model }))
        + (deps.openBoardSettings ? ` <button type="button" class="btn small" data-map-ask-board-settings>${esc(t('qb.shell.newRoomBoardSettings'))}</button>` : '');
    } else if (q?.enabled && spec.kind === 'delete' && r) {
      const n = Number(q.activeQuests?.(r.id)) || 0;
      if (n) html = esc(t('qb.shell.deleteActiveQuests', { count: n }));
    }
    el.innerHTML = html;
    el.hidden = !html;
    el.classList.toggle('warn', spec.kind === 'delete');
  }
  // 템플릿에서 만든 방은 requestId를 붙여 보낸다. 서버 오류가 같은 requestId로 오면 그 오류가 이 만들기의 것이다
  const newRequestId = () => ((globalThis.crypto as Partial<Crypto> | undefined)?.randomUUID ? crypto.randomUUID() : `rc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const sendCreate = (msg: CreateMsg) => {
    const out = { ...msg, requestId: newRequestId() };
    if (!deps.send(out)) return false;
    ui.lastCreate = out;
    return true;
  };
  function submitAsk() {
    const spec = ui.ask;
    if (!spec) return;
    const r = spec.roomId ? findRoom(spec.roomId) : undefined;
    if (spec.kind === 'delete') {
      if (r && deps.send({ type: 'deleteRoom', roomId: r.id })) showUndo(r);
      return ask.close();
    }
    if (spec.kind === 'cwdRetry') {
      const { defaultCwd, requestId, ...rest } = spec.msg!;
      if (sendCreate(rest)) ask.close();
      return;
    }
    const name = $<HTMLInputElement>('#map-ask-name').value.trim();
    if (spec.kind === 'rename' && name === roomName(r)) return ask.close();
    const errKey = nameError(name, rooms(), spec.kind === 'rename' ? spec.roomId ?? null : null);
    if (errKey) { $('#map-ask-error').textContent = t(errKey); $('#map-ask-name').focus(); return; }
    const tpl = spec.kind === 'create' && spec.src === 'template' ? currentTemplate() : null;
    if (spec.kind === 'create' && spec.src === 'template' && !tpl) { $('#map-ask-error').textContent = t('map.tplNone'); return; }
    const sent = spec.kind === 'create' ? sendCreate(createRoomMsg(name, tpl)) : deps.send({ type: 'updateRoom', roomId: spec.roomId, name });
    if (sent) ask.close();
  }
  // createRoom이 room.err.cwdInvalid로 거부되면(템플릿 폴더가 사라짐) 폴더 없이 만들지 묻는다 → 처리했으면 true
  function onCreateError(m: { requestId?: string; message?: { k?: string } } | null | undefined) {
    const last = ui.lastCreate;
    if (!last || !m?.requestId || m.requestId !== last.requestId) return false;
    ui.lastCreate = null;
    if (m.message?.k !== 'room.err.cwdInvalid' || !last.defaultCwd) return false;
    if (ask.open) ask.close();
    openAsk({ kind: 'cwdRetry', msg: last });
    return true;
  }

  // 방 만들기 창의 템플릿 고르기. 사용자 템플릿 목록이 바뀌면(다른 탭에서 저장·삭제) 다시 그린다
  const templates = () => roomTemplateList(userTemplates());
  const currentTemplate = () => (ui.ask?.tplId && templates().find((x) => x.id === ui.ask!.tplId)) || null;
  function renderTemplatePick() {
    const spec = ui.ask;
    if (!spec || spec.kind !== 'create') return;
    const box = $('#map-ask-tpl'), sel = $<Rendered<HTMLSelectElement>>('#map-ask-tpl-select');
    box.hidden = spec.src !== 'template';
    const list = templates();
    if (spec.tplId && !list.some((x) => x.id === spec.tplId)) spec.tplId = null; // 지워진 템플릿
    if (spec.src === 'template' && !spec.tplId && list[0]) spec.tplId = list[0].id;
    const opt = (x: ReturnType<typeof templates>[number]) => `<option value="${esc(x.id)}"${x.id === spec.tplId ? ' selected' : ''}>${esc(x.name)}</option>`;
    const mine = list.filter((x) => !x.builtin);
    const html = `<optgroup label="${esc(t('map.tplBuiltin'))}">${list.filter((x) => x.builtin).map(opt).join('')}</optgroup>`
      + (mine.length ? `<optgroup label="${esc(t('map.tplMine', { count: mine.length }))}">${mine.map(opt).join('')}</optgroup>` : '');
    if (sel.renderedHTML !== html) { sel.innerHTML = html; sel.renderedHTML = html; }
    if (spec.tplId) sel.value = spec.tplId;
    const tpl = currentTemplate();
    $('#map-ask-tpl-rules').textContent = tpl ? (tpl.rules.trim() || t('map.tplNoRules')) : '';
    const ln = lockNames(tpl?.locks);
    $('#map-ask-tpl-locks').hidden = !ln.length;
    $('#map-ask-tpl-locks').textContent = ln.length ? t('map.tplLocks', { count: ln.length, names: ln.join(', ') }) : '';
    $('#map-ask-tpl-cwd').hidden = !tpl?.defaultCwd;
    $('#map-ask-tpl-cwd').textContent = tpl?.defaultCwd ? t('map.tplCwd', { path: tpl.defaultCwd }) : '';
    const delBtn = $('#map-ask-tpl-delete');
    delBtn.hidden = !tpl || tpl.builtin;
    if (delBtn.dataset.confirm && delBtn.dataset.confirm !== tpl?.id) delete delBtn.dataset.confirm;
    if (!delBtn.dataset.confirm) delBtn.textContent = t('map.tplDelete');
    $('#map-ask-text').textContent = t(spec.src === 'template' ? 'map.tplHint' : 'map.nameHint');
    // 이름 칸이 비었거나 직전 템플릿이 채운 값 그대로면 템플릿 이름으로 채운다 (사용자가 쓴 이름은 덮지 않는다)
    const input = $<HTMLInputElement>('#map-ask-name');
    const fill = spec.src === 'template' && tpl ? suggestRoomName(tpl.name, rooms()) : '';
    if (!input.value.trim() || input.value === spec.prefill) { input.value = fill; spec.prefill = fill; }
  }
  $('#map-ask-source').addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (!ui.ask || el.name !== 'map-ask-src') return;
    ui.ask.src = el.value;
    $('#map-ask-error').textContent = '';
    renderTemplatePick();
  });
  $('#map-ask-tpl-select').addEventListener('change', (e) => {
    if (!ui.ask) return;
    ui.ask.tplId = (e.target as HTMLSelectElement).value;
    renderTemplatePick();
  });
  $('#map-ask-tpl-delete').addEventListener('click', () => {
    const tpl = currentTemplate();
    if (!tpl || tpl.builtin) return;
    // 지우기 전에 한 번 더 묻는다 (버튼 글자가 '정말 지우기'로 바뀌고, 다시 누르면 지운다)
    const btn = $('#map-ask-tpl-delete');
    if (btn.dataset.confirm !== tpl.id) { btn.dataset.confirm = tpl.id; btn.textContent = t('map.tplDeleteConfirm', { name: tpl.name }); return; }
    delete btn.dataset.confirm; btn.textContent = t('map.tplDelete');
    deps.send({ type: 'deleteRoomTemplate', templateId: tpl.id });
  });

  // ───────── 지도 안 토스트 (모달 위에 보여야 해서 #map-dialog 안에 둔다) ─────────
  // ui.toast: null | { kind:'msg'|'delete'|'move', text?, roomId?, batch?, left, deadline, timer }
  //  - msg: 일반 안내 (showToast(text) — map-templates.js도 이 이름으로 부른다)
  //  - delete: 방 삭제 + [되돌리기]
  //  - move: 동료 이동 + [규칙 보기] [되돌리기]. 떠 있는 동안 이어진 이동은 합치고 시간을 다시 센다
  // 마우스를 올려 두거나 토스트 안 버튼에 포커스가 있으면 시간이 멈춘다
  const TOAST_MS: Record<Toast['kind'], number> = { msg: 4000, delete: 10000, move: 8000 };
  const hold = { hover: false, focus: false };
  const held = () => hold.hover || hold.focus;
  function startToast(kind: Toast['kind'], extra: Partial<Toast>) {
    clearTimeout(ui.toast?.timer);
    ui.toast = { kind, ...extra, left: TOAST_MS[kind] };
    drawToast();
    armToast();
  }
  function armToast() {
    const tt = ui.toast;
    if (!tt) return;
    clearTimeout(tt.timer);
    if (held()) return;
    tt.deadline = Date.now() + tt.left;
    tt.timer = setTimeout(hideToast, tt.left);
  }
  function holdToast(key: 'hover' | 'focus', on: boolean) {
    const tt = ui.toast;
    const was = held();
    hold[key] = on;
    if (!tt || was === held()) return;
    if (held()) { clearTimeout(tt.timer); tt.left = Math.max(0, tt.deadline! - Date.now()); }
    else { tt.left = Math.max(tt.left, 2000); armToast(); } // 손을 뗀 뒤에도 읽을 시간은 남긴다
  }
  function drawToast() {
    const tt = ui.toast;
    if (!tt) return;
    if (tt.kind === 'move') {
      tt.batch = tt.batch!.filter((m) => deps.getAgents().has(m.agentId)); // 그사이 해고된 동료는 뺀다
      if (!tt.batch.length) return hideToast();
    }
    const btn = (attr: string, key: string) => `<button type="button" class="btn small" ${attr}>${esc(t(key))}</button>`;
    let text = tt.text, actions = '';
    if (tt.kind === 'delete') actions = btn('data-map-undo', 'map.undo');
    if (tt.kind === 'move') {
      text = moveToastText(tt.batch!, deps.getAgents(), rooms());
      const rulesRoom = rulesRoomOf(tt.batch!, rooms());
      actions = (rulesRoom ? btn(`data-map-view-rules="${esc(rulesRoom)}"`, 'map.viewRules') : '') + btn('data-map-undo-move', 'map.undo');
    }
    const html = `<p class="map-toast-text">${esc(text)}</p>${actions ? `<div class="map-toast-actions">${actions}</div>` : ''}`;
    if (toastEl.renderedHTML !== html) { toastEl.innerHTML = html; toastEl.renderedHTML = html; }
    toastEl.classList.toggle('move', tt.kind === 'move');
    toastEl.hidden = false;
  }
  function hideToast() {
    clearTimeout(ui.toast?.timer);
    ui.toast = null; hold.focus = false;
    toastEl.hidden = true; toastEl.innerHTML = ''; toastEl.renderedHTML = '';
  }
  const showToast = (text: string) => startToast('msg', { text });
  const showUndo = (room: MapRoom) => startToast('delete', { roomId: room.id, text: t('map.deleted', { name: roomName(room) }) });
  // 동료를 옮기면(메뉴·끌어 놓기 모두) 이동 토스트에 합친다
  function recordMove(move: Move) {
    if (ui.toast?.kind !== 'move') return startToast('move', { batch: mergeMoves([], move) });
    ui.toast.batch = mergeMoves(ui.toast.batch!, move);
    ui.toast.left = TOAST_MS.move;
    drawToast();
    armToast();
  }
  function moveAgent(agentId: string, to: string, { record = true } = {}) {
    const a = deps.getAgents().get(agentId);
    if (!a) return;
    const from = roomIdOf(a, rooms());
    if (from === to) return;
    if (deps.send({ type: 'moveAgent', id: agentId, roomId: to }) && record) recordMove({ agentId, from, to });
  }
  toastEl.addEventListener('mouseenter', () => holdToast('hover', true));
  toastEl.addEventListener('mouseleave', () => holdToast('hover', false));
  toastEl.addEventListener('focusin', () => holdToast('focus', true));
  toastEl.addEventListener('focusout', (e) => { if (!toastEl.contains(e.relatedTarget as Node | null)) holdToast('focus', false); });

  // ───────── 끌어 놓기로 옮기기 (1b) ─────────
  // 마우스·펜만 끈다. 터치는 화면 스크롤과 겹치므로 지금처럼 초상화를 눌러 메뉴로 옮긴다 (키보드도 메뉴)
  // 6px 넘게 움직여야 끌기가 시작되고, 그보다 짧으면 보통 클릭(메뉴 열기)이다
  const drag: { id: string | null; pid: number | null; x0: number; y0: number; on: boolean; over: string | null | undefined; ghost: HTMLElement | null; justDropped: boolean } = { id: null, pid: null, x0: 0, y0: 0, on: false, over: null, ghost: null, justDropped: false };
  const sourceRoom = () => roomIdOf(deps.getAgents().get(drag.id!), rooms());
  function startDrag() {
    const a = deps.getAgents().get(drag.id!);
    if (!a) return endDrag();
    closeMenu();
    drag.on = true;
    const g = document.createElement('div');
    g.className = 'map-drag-ghost';
    g.setAttribute('aria-hidden', 'true');
    g.innerHTML = `<span class="map-portrait">${deps.portraitImg(a.hero, '')}</span><span class="map-drag-text"><b>${esc(a.name)}</b><small></small></span>`;
    dialog.append(g);
    drag.ghost = g;
    dialog.classList.add('map-dragging');
    markDrag();
  }
  function dragTo(x: number, y: number) {
    const g = drag.ghost!;
    g.style.transform = `translate(${x + 14}px, ${y + 14}px)`;
    const card = document.elementFromPoint(x, y)?.closest?.('.room-card') as HTMLElement | null | undefined;
    const roomId = card && body.contains(card) ? card.dataset.room : null;
    const room = roomId && findRoom(roomId);
    drag.over = room && roomId !== sourceRoom() ? roomId : null;
    g.querySelector('small')!.textContent = room ? `${roomName(room)} · ${movePreviewText(deps.getAgents().get(drag.id!), room, rooms())}` : t('map.dragHint');
    markDrag();
    // 지도 위아래 끝 가까이 끌면 스크롤 (1·2열 좁은 화면)
    const b = body.getBoundingClientRect();
    if (y < b.top + 40) body.scrollTop -= 14;
    else if (y > b.bottom - 40) body.scrollTop += 14;
  }
  // 다시 그려져도(render) 강조가 남게, 상태에서 클래스를 다시 단다
  function markDrag() {
    for (const el of body.querySelectorAll('.drop-target, .map-agent.dragging')) el.classList.remove('drop-target', 'dragging');
    if (!drag.on) return;
    body.querySelector(`[data-map-agent="${CSS.escape(drag.id!)}"]`)?.classList.add('dragging');
    if (drag.over) body.querySelector(`.room-card[data-room="${CSS.escape(drag.over)}"]`)?.classList.add('drop-target');
  }
  function endDrag() {
    drag.ghost?.remove();
    Object.assign(drag, { id: null, pid: null, on: false, over: null, ghost: null });
    dialog.classList.remove('map-dragging');
    markDrag();
  }
  body.addEventListener('pointerdown', (e) => {
    const btn = (e.target as Element).closest('[data-map-agent]') as WithData<'mapAgent'> | null;
    if (!btn || e.button !== 0 || e.pointerType === 'touch' || !deps.isConnected()) return;
    Object.assign(drag, { id: btn.dataset.mapAgent, pid: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, over: null });
  });
  addEventListener('pointermove', (e) => {
    if (!drag.id || e.pointerId !== drag.pid) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
      startDrag();
      if (!drag.on) return;
    }
    dragTo(e.clientX, e.clientY);
  });
  addEventListener('pointerup', (e) => {
    if (!drag.id || e.pointerId !== drag.pid) return;
    const { on, over, id } = drag;
    endDrag();
    if (!on) return;
    // 놓은 뒤 따라오는 click이 메뉴를 열지 않게 한 번 막는다
    drag.justDropped = true;
    setTimeout(() => { drag.justDropped = false; }, 0);
    if (over) moveAgent(id, over);
  });
  addEventListener('pointercancel', (e) => { if (drag.id && e.pointerId === drag.pid) endDrag(); });
  body.addEventListener('dragstart', (e) => e.preventDefault()); // 초상화 img의 기본 끌기(HTML5 DnD)가 포인터 이벤트를 끊지 않게

  // ───────── 방 순서 바꾸기 (2단계): ⋯ 앞으로/뒤로 · 카드 머리 손잡이(⠿) 끌기 · 손잡이에서 화살표 키 ─────────
  // 화면은 미리 바꾸지 않는다. 서버가 rooms를 방송하면 그 순서로 다시 그린다 (낡은 목록이면 room.err.reorderStale)
  function sendOrder(ids: string[] | null) { if (ids) deps.send({ type: 'reorderRooms', ids }); }
  // 손잡이 끌기: 동료 끌기(초상화)와 따로 센다. 손잡이에 touch-action:none을 줘서 터치로도 끈다
  const rdrag: { id: string | null; pid: number | null; x0: number; y0: number; on: boolean; target: string | null; after: boolean; ghost: HTMLElement | null; justDropped: boolean } = { id: null, pid: null, x0: 0, y0: 0, on: false, target: null, after: false, ghost: null, justDropped: false };
  const gridCols = () => {
    const g = body.querySelector('.map-grid');
    return g ? getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length : 1;
  };
  function startReorder() {
    const r = findRoom(rdrag.id);
    if (!r) return endReorder();
    closeMenu();
    rdrag.on = true;
    const g = document.createElement('div');
    g.className = 'map-drag-ghost room-ghost';
    g.setAttribute('aria-hidden', 'true');
    g.innerHTML = `<span class="map-drag-text"><b>⠿ ${esc(roomName(r))}</b><small>${esc(t('map.reorderHint'))}</small></span>`;
    dialog.append(g);
    rdrag.ghost = g;
    dialog.classList.add('map-dragging');
    markReorder();
  }
  function reorderTo(x: number, y: number) {
    rdrag.ghost!.style.transform = `translate(${x + 14}px, ${y + 14}px)`;
    const card = document.elementFromPoint(x, y)?.closest?.('.room-card') as HTMLElement | null | undefined;
    const id = card && body.contains(card) ? card.dataset.room : null;
    if (id && id !== rdrag.id) {
      const b = card!.getBoundingClientRect();
      // 여러 열이면 가로 가운데, 한 열이면 세로 가운데를 기준으로 앞/뒤를 나눈다
      rdrag.target = id;
      rdrag.after = id !== LOBBY_ID && (gridCols() > 1 ? x > b.left + b.width / 2 : y > b.top + b.height / 2);
    } else if (!id) rdrag.target = null;
    markReorder();
    const bb = body.getBoundingClientRect();
    if (y < bb.top + 40) body.scrollTop -= 14;
    else if (y > bb.bottom - 40) body.scrollTop += 14;
  }
  function markReorder() {
    for (const el of body.querySelectorAll('.room-card.reordering, .room-card.drop-before, .room-card.drop-after')) el.classList.remove('reordering', 'drop-before', 'drop-after');
    if (!rdrag.on) return;
    const card = (id: string) => body.querySelector(`.room-card[data-room="${CSS.escape(id)}"]`);
    card(rdrag.id!)?.classList.add('reordering');
    const ok = rdrag.target && placeRoom(rooms(), rdrag.id!, rdrag.target, rdrag.after);
    if (ok) card(rdrag.target!)?.classList.add(rdrag.after ? 'drop-after' : 'drop-before');
  }
  function endReorder() {
    rdrag.ghost?.remove();
    Object.assign(rdrag, { id: null, pid: null, on: false, target: null, after: false, ghost: null });
    if (!drag.on) dialog.classList.remove('map-dragging');
    markReorder();
  }
  body.addEventListener('pointerdown', (e) => {
    const grip = (e.target as Element).closest('[data-map-room-grip]') as WithData<'mapRoomGrip', HTMLButtonElement> | null;
    if (!grip || e.button !== 0 || grip.disabled) return;
    // 같은 손잡이: 격자에서는 순서 끌기, 자유 배치에서는 위치 끌기
    const target = ui.free ? fdrag : rdrag;
    Object.assign(target, { id: grip.dataset.mapRoomGrip, pid: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, target: null });
    e.preventDefault(); // 글자 선택이 시작되지 않게
  });
  addEventListener('pointermove', (e) => {
    if (fdrag.id && e.pointerId === fdrag.pid) return freeMove(e);
    if (!rdrag.id || e.pointerId !== rdrag.pid) return;
    if (!rdrag.on) {
      if (Math.hypot(e.clientX - rdrag.x0, e.clientY - rdrag.y0) < 6) return;
      startReorder();
      if (!rdrag.on) return;
    }
    reorderTo(e.clientX, e.clientY);
  });
  addEventListener('pointerup', (e) => {
    if (fdrag.id && e.pointerId === fdrag.pid) return freeDrop();
    if (!rdrag.id || e.pointerId !== rdrag.pid) return;
    const { on, id, target, after } = rdrag;
    endReorder();
    if (!on) return;
    rdrag.justDropped = true;
    setTimeout(() => { rdrag.justDropped = false; }, 0);
    if (target) sendOrder(placeRoom(rooms(), id!, target, after));
  });
  addEventListener('pointercancel', (e) => {
    if (rdrag.id && e.pointerId === rdrag.pid) endReorder();
    if (fdrag.id && e.pointerId === fdrag.pid) endFree(true);
  });

  // ───────── 자유 배치 (3단계): 손잡이로 카드 위치 끌기 · 화살표 1% · Shift 5% ─────────
  // 화면은 저장된 pos(rooms·mapLayout 방송)를 따른다. 예외는 '보낸 뒤 방송을 기다리는 자리'(pending) 하나:
  //  끌어 놓거나 화살표로 옮긴 자리는 방송이 같은 값으로 오면 지우고, 오지 않으면(거부 등) PENDING_MS 뒤 저장된 자리로 되돌린다.
  //  화살표 연타는 pending에서 누적해 화면만 옮기고, 멈춘 뒤 KEY_SAVE_MS에 한 번 저장한다
  const fdrag: { id: string | null; pid: number | null; x0: number; y0: number; on: boolean; dx: number; dy: number; left: number; top: number; justDropped: boolean } = { id: null, pid: null, x0: 0, y0: 0, on: false, dx: 0, dy: 0, left: 0, top: 0, justDropped: false };
  const PENDING_MS = 2500, KEY_SAVE_MS = 300;
  const pending = new Map<string, { pos: Pos; until: number; timer: ReturnType<typeof setTimeout> | undefined }>(); // id → { pos, until, timer }
  const canvasEl = () => body.querySelector<HTMLElement>('.map-canvas');
  const cardEl = (id: string) => body.querySelector<HTMLElement>(`[data-room="${CSS.escape(id)}"]`);
  function sendPos(id: string, pos: Pos | null) { if (pos) deps.send({ type: 'moveRoomPos', roomId: id, pos }); }
  // 서버에 저장된 pos (사무소는 officePos)
  const storedPos = (id: string) => clampPos(id === OFFICE_ID ? layout().officePos : liveRooms(rooms()).find((r) => r.id === id)?.pos);
  // 화면에 보일 pos: 방송을 기다리는 자리가 있으면 그것, 아니면 저장된 pos, 둘 다 없으면 null(빈자리에 자동 배치)
  function shownPos(id: string) {
    const p = pending.get(id);
    if (p && (samePos(p.pos, storedPos(id)) || Date.now() > p.until)) { clearTimeout(p.timer); pending.delete(id); }
    return pending.get(id)?.pos || storedPos(id);
  }
  // 보낸 자리를 pending으로 두고, PENDING_MS 뒤에도 방송이 같은 값을 안 주면 다시 그려 저장된 자리로
  //  send:false + wait:true → 화살표 연타 중 (저장 전이라 시간 제한 없음)
  function holdPos(id: string, pos: Pos, { send = true, wait = false } = {}) {
    const old = pending.get(id);
    clearTimeout(old?.timer);
    const entry = { pos, until: wait ? Infinity : Date.now() + PENDING_MS, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    pending.set(id, entry);
    if (send) sendPos(id, pos);
    if (!wait) entry.timer = setTimeout(() => { if (pending.get(id) === entry) { pending.delete(id); render(); } }, PENDING_MS + 50);
  }
  // 그린 뒤: 캔버스 기준 높이 --hv를 정하고, pos 없는 카드를 실제 크기로 재서 빈자리에 놓고(그 자리를 한 번 저장),
  //  캔버스 높이를 가장 아래 카드에 맞춘다(스크롤)
  const autoSent = new Map<string, Pos>(); // id → 보낸 자동 자리 (방송 전 같은 값을 다시 보내지 않게)
  function layoutFree() {
    const c = canvasEl();
    if (!c) return;
    const areaW = c.clientWidth, areaH = virtualHeight(areaW);
    c.style.setProperty('--hv', `${areaH}px`);
    const cards = [...c.querySelectorAll<WithData<'room'>>(':scope > [data-room]')];
    const items = cards.map((el) => ({ id: el.dataset.room, w: el.offsetWidth, h: el.offsetHeight, pos: el.hasAttribute('data-auto') ? null : shownPos(el.dataset.room), center: el.dataset.room === OFFICE_ID }));
    const placed = placeCards({ areaW, areaH, items });
    let bottom = 0, autoPlaced = false;
    for (const el of cards) {
      const id = el.dataset.room, p = placed.get(id);
      if (el.hasAttribute('data-auto') && p) {
        // 자동 자리도 pending으로 잡아 둔다 → 다음 그리기부터 그 자리로 그려지고, 같은 값의 방송이 와도 다시 그리지 않는다
        el.style.setProperty('--x', String(p.pos.x)); el.style.setProperty('--y', String(p.pos.y));
        const fresh = !samePos(autoSent.get(id), p.pos);
        if (fresh) autoSent.set(id, p.pos);
        holdPos(id, p.pos, { send: fresh });
        autoPlaced = true;
      }
      const top = fdrag.on && fdrag.id === id ? fdrag.top : p?.top ?? 0;
      bottom = Math.max(bottom, top + el.offsetHeight);
    }
    c.style.height = `${Math.max(baseHeight(areaW), Math.ceil(bottom + 24))}px`;
    if (autoPlaced) queueMicrotask(render); // data-auto → 정한 자리로 한 번 다시 그린다
  }
  function freeMove(e: PointerEvent) {
    if (!fdrag.on) {
      if (Math.hypot(e.clientX - fdrag.x0, e.clientY - fdrag.y0) < 6) return;
      const card = cardEl(fdrag.id!);
      if (!card || !canvasEl()) return endFree(true);
      closeMenu();
      const r = card.getBoundingClientRect();
      Object.assign(fdrag, { on: true, dx: fdrag.x0 - r.left, dy: fdrag.y0 - r.top });
      dialog.classList.add('map-dragging');
    }
    const card = cardEl(fdrag.id!), c = canvasEl();
    if (!card || !c) return endFree(true);
    const cr = c.getBoundingClientRect();
    const areaH = virtualHeight(c.clientWidth);
    fdrag.left = Math.round(Math.min(Math.max(0, e.clientX - fdrag.dx - cr.left), Math.max(0, cr.width - card.offsetWidth)));
    fdrag.top = Math.round(Math.min(Math.max(0, e.clientY - fdrag.dy - cr.top), Math.max(0, areaH - FREE_HEAD)));
    card.style.left = `${fdrag.left}px`; card.style.top = `${fdrag.top}px`;
    card.classList.add('moving');
    // 아래로 끌면 캔버스가 따라 늘어난다 (영역 높이 안에서)
    const need = fdrag.top + card.offsetHeight + 24;
    if (need > c.clientHeight) c.style.height = `${Math.ceil(need)}px`;
    const bb = body.getBoundingClientRect();
    if (e.clientY < bb.top + 40) body.scrollTop -= 14;
    else if (e.clientY > bb.bottom - 40) body.scrollTop += 14;
  }
  function freeDrop() {
    const { on, id, left, top } = fdrag;
    const card = cardEl(id!), c = canvasEl();
    const pos = on && card && c ? posFromPx({ left, top, cardW: card.offsetWidth, areaW: c.clientWidth, areaH: virtualHeight(c.clientWidth) }) : null;
    endFree(false);
    if (!on) return;
    fdrag.justDropped = true;
    setTimeout(() => { fdrag.justDropped = false; }, 0);
    if (pos) holdPos(id!, pos);
    render();
  }
  function endFree(cancel: boolean) {
    const was = fdrag.on;
    Object.assign(fdrag, { id: null, pid: null, on: false });
    if (!drag.on && !rdrag.on) dialog.classList.remove('map-dragging');
    body.querySelector('.moving')?.classList.remove('moving');
    if (cancel && was) { body.renderedHTML = ''; render(); } // 끌기 취소 → 저장된 자리로
  }
  // 지금 화면의 pos (키보드 이동의 출발점): pending → 저장된 pos → 자동 배치된 자리
  function currentPos(id: string) {
    const shown = shownPos(id);
    if (shown) return shown;
    const el = cardEl(id), c = canvasEl();
    if (!el || !c) return null;
    const cs = getComputedStyle(el);
    return clampPos({ x: cs.getPropertyValue('--x'), y: cs.getPropertyValue('--y') });
  }
  // 격자 → 자유 배치. pos 없는 카드는 자유 배치 화면에서 실제 크기를 재서 읽는 순서(3칸)대로 빈자리에 놓고 저장한다(layoutFree)
  function switchToFree() { deps.send({ type: 'setMapLayout', layout: 'free' }); }
  let keyTimer: ReturnType<typeof setTimeout> | undefined;

  // 키보드: 격자에서는 손잡이 ←/↑ 앞으로, →/↓ 뒤로. 자유 배치에서는 화살표 1%·Shift 5% 이동 (다시 그려져도 FOCUS_KEYS로 손잡이에 초점이 남는다)
  body.addEventListener('keydown', (e) => {
    const grip = (e.target as Element).closest?.('[data-map-room-grip]') as WithData<'mapRoomGrip', HTMLButtonElement> | null | undefined;
    if (!grip || grip.disabled) return;
    if (ui.free) {
      const id = grip.dataset.mapRoomGrip;
      const next = nudgePos(currentPos(id), e.key, e.shiftKey);
      if (!next) return;
      e.preventDefault();
      // 연타는 화면에서만 누적하고, 멈춘 뒤 한 번 저장
      holdPos(id, next, { send: false, wait: true });
      render();
      clearTimeout(keyTimer);
      keyTimer = setTimeout(() => { const p = pending.get(id); if (p && p.until === Infinity) holdPos(id, p.pos); }, KEY_SAVE_MS);
      return;
    }
    const delta = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
    if (!delta) return;
    e.preventDefault();
    sendOrder(shiftRoom(rooms(), grip.dataset.mapRoomGrip, delta));
  });

  // ───────── 이벤트 ─────────
  body.addEventListener('click', (ev) => {
    const e = ev as On<typeof ev>;
    if (drag.justDropped || rdrag.justDropped || fdrag.justDropped) return;
    const lay = e.target.closest('[data-map-layout]') as WithData<'mapLayout'> | null;
    if (lay) { closeMenu(); return lay.dataset.mapLayout === 'free' ? switchToFree() : deps.send({ type: 'setMapLayout', layout: 'grid' }); }
    if (e.target.closest('[data-map-room-grip]')) return closeMenu(); // 손잡이는 끌기·화살표 키 전용
    if (e.target.closest('[data-map-board-settings]')) { // 6.8 게시판 설정 창 (사무소 규칙 패널과는 따로)
      closeMenu();
      deps.openBoardSettings?.();
      return;
    }
    if (e.target.closest('[data-map-office]')) {
      closeMenu();
      if (typeof roomUI.openOfficeSettings === 'function') roomUI.openOfficeSettings();
      else showToast(t('map.officeUnavailable'));
      return;
    }
    const roomMenu = e.target.closest('[data-map-room-menu]') as WithData<'mapRoomMenu'> | null;
    if (roomMenu) {
      const same = ui.menu?.kind === 'room' && ui.menu.roomId === roomMenu.dataset.mapRoomMenu;
      closeMenu();
      if (!same) openMenu({ kind: 'room', roomId: roomMenu.dataset.mapRoomMenu }, roomMenu);
      return;
    }
    const agent = e.target.closest('[data-map-agent]') as WithData<'mapAgent'> | null;
    if (agent) {
      const same = ui.menu?.kind === 'agent' && ui.menu.agentId === agent.dataset.mapAgent;
      closeMenu();
      if (!same) openMenu({ kind: 'agent', agentId: agent.dataset.mapAgent }, agent);
      return;
    }
    closeMenu();
    const hire = e.target.closest('[data-map-hire]') as WithData<'mapHire'> | null;
    if (hire) return deps.openHire(hire.dataset.mapHire);
    if (e.target.closest('[data-map-create]')) return openAsk({ kind: 'create' });
  });
  // 방 카드 더블클릭 → 그 방으로 이동 (전장·로그 방 필터를 그 방으로 바꾸고 지도를 닫는다). 카드 안 버튼 위에서는 무시
  body.addEventListener('dblclick', (ev) => {
    const e = ev as On<typeof ev>;
    if (e.target.closest('button, input, select, textarea, a')) return;
    const card = e.target.closest('[data-room]') as WithData<'room'> | null;
    if (!card || !findRoom(card.dataset.room) || typeof deps.goRoom !== 'function') return;
    e.preventDefault();
    getSelection?.()?.removeAllRanges(); // 더블클릭으로 선택된 방 이름 글자를 지운다
    if (deps.goRoom(card.dataset.room) !== false) close();
  });
  menu.addEventListener('click', (ev) => {
    const e = ev as On<typeof ev>;
    const spec = ui.menu;
    const move = e.target.closest('[data-map-move]') as WithData<'mapMove', HTMLButtonElement> | null;
    if (move && spec?.kind === 'agent') {
      if (!move.disabled) moveAgent(spec.agentId, move.dataset.mapMove);
      const back = anchorOf(spec);
      closeMenu();
      return back?.focus(); // 키보드로 옮긴 뒤에도 초점이 지도 안에 남게
    }
    const prompt = e.target.closest('[data-map-prompt]') as WithData<'mapPrompt'> | null;
    if (prompt) { closeMenu(); return openPromptView(prompt.dataset.mapPrompt); }
    const act = (e.target.closest('[data-map-act]') as WithData<'mapAct'> | null)?.dataset.mapAct;
    if (!act || spec?.kind !== 'room') return;
    const roomId = spec.roomId;
    closeMenu();
    if (act === 'rename') openAsk({ kind: 'rename', roomId });
    else if (act === 'delete') openAsk({ kind: 'delete', roomId });
    else if (act === 'settings') openRoomSettings(roomId);
    else if (act === 'post') { close(); deps.postQuest?.(roomId); }
    else if (act.startsWith('batch-')) {
      // 방 일괄 출근·퇴근·해고: 확인 창·worktree 정리 질문은 파티 일괄 처리와 같은 것을 쓴다 (app.js)
      const kind = act.slice(6);
      const list = roomBatchTargets(groupAgents(agents(), rooms())[roomId] || [])[kind as 'summon' | 'dismiss' | 'fire'] || [];
      if (list.length) deps.roomBatch?.(kind, list, roomName(findRoom(roomId)));
    }
    else if (act === 'forward' || act === 'back') {
      sendOrder(shiftRoom(rooms(), roomId, act === 'forward' ? -1 : 1));
      body.querySelector<HTMLElement>(`[data-map-room-menu="${CSS.escape(roomId)}"]`)?.focus();
    }
  });
  // 메뉴 안 위아래 화살표로 항목 이동
  menu.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const items = [...menu.querySelectorAll<HTMLElement>('button:not([disabled])')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    e.preventDefault();
  });
  toastEl.addEventListener('click', (ev) => {
    const e = ev as On<typeof ev>;
    const tt = ui.toast;
    if (!tt) return;
    if (e.target.closest('[data-map-undo]') && tt.kind === 'delete') {
      if (deps.send({ type: 'restoreRoom', roomId: tt.roomId })) hideToast();
    } else if (e.target.closest('[data-map-undo-move]') && tt.kind === 'move') {
      for (const m of undoMoves(tt.batch!, rooms())) moveAgent(m.id, m.roomId, { record: false });
      hideToast();
    } else {
      const rules = e.target.closest('[data-map-view-rules]') as WithData<'mapViewRules'> | null;
      if (rules) openRoomSettings(rules.dataset.mapViewRules); // 토스트는 남겨 둔다 (규칙을 본 뒤 되돌릴 수 있게)
    }
  });
  attachTemplates({ body, send: deps.send, getRooms: rooms, notify: (text) => showToast(text) }); // 1b 빈 지도 템플릿 (dev2)
  $('#map-close').onclick = close;
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close(); // 바깥(배경) 클릭으로 닫기
    else if (ui.menu && !menu.contains(e.target as Node) && !body.contains(e.target as Node)) closeMenu();
  });
  // Esc: 메뉴가 열려 있으면 메뉴만 닫는다. cancel 이벤트는 사용자 활성화가 없으면 취소되지 않아 keydown에서 먼저 막는다
  const escMenu = (e: Event) => {
    if (!ui.menu) return false;
    e.preventDefault(); e.stopPropagation();
    const back = anchorOf(ui.menu); closeMenu();
    back?.focus();
    return true;
  };
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (drag.on) { e.preventDefault(); e.stopPropagation(); endDrag(); return; } // 끄는 중 Esc → 끌기만 취소
    if (rdrag.on) { e.preventDefault(); e.stopPropagation(); endReorder(); return; }
    if (fdrag.on) { e.preventDefault(); e.stopPropagation(); endFree(true); return; }
    escMenu(e);
  });
  dialog.addEventListener('cancel', (e) => {
    if (drag.on) { e.preventDefault(); endDrag(); } else if (rdrag.on) { e.preventDefault(); endReorder(); } else if (fdrag.on) { e.preventDefault(); endFree(true); } else escMenu(e);
  });
  dialog.addEventListener('close', () => { endDrag(); endReorder(); endFree(false); closeMenu(); hideToast(); });
  body.addEventListener('scroll', () => { if (!drag.on && !rdrag.on && !fdrag.on) closeMenu(); }, { passive: true });
  // 폭이 720px을 넘나들면 자유 배치 ↔ 격자 보기가 바뀐다 (끄는 중엔 그대로)
  addEventListener('resize', () => {
    if (dialog.open && !fdrag.on) { if (ui.free !== isFreeLayout(layout().layout, innerWidth)) render(); else if (ui.free) layoutFree(); } // 폭이 바뀌면 --hv·캔버스 높이도
    if (ui.menu) place();
  });
  $('#map-ask-form').addEventListener('submit', (e) => { e.preventDefault(); submitAsk(); });
  $('#map-ask-name').addEventListener('input', () => { $('#map-ask-error').textContent = ''; });
  $('#map-ask-cancel').onclick = () => ask.close();
  // close 이벤트는 늦게 올 수 있다: 그사이 새 창(예: 폴더 없이 만들까요?)이 열렸으면 그 상태는 지우지 않는다
  ask.addEventListener('close', () => { if (!ask.open) ui.ask = null; });

  return {
    open, close, render,
    get isOpen() { return dialog.open; },
    // 지도가 열려 있을 때 서버 오류는 모달 뒤의 전역 토스트 대신 지도 안에 보여 준다.
    //  m(오류 메시지)의 requestId가 방 의뢰 창의 것이면 그 창 안에 적는다
    showError(text: string, m?: Parameters<typeof onCreateError>[0]) { if (onCreateError(m)) return; if (dialog.open) showToast(text); },
  };
}
