// 전장·로그 방 필터 (public/room-filter.ts) — v4-work-plan 6.1
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, setOverrides, t } from '../public/i18n.js';
import { ALL, STORAGE_KEY, effectiveFilter, isGone, agentVisible, logVisible, filterOptions, readFilter, writeFilter } from '../public/room-filter.js';
import { roomTerms } from '../public/pack-engine.js';
import { roomName } from '../public/room-ui.js';

type Room = { id: string; name?: string | null; order?: number; deletedAt?: number | null };
type Agent = { id: string; roomId?: string; name?: string };
type Storage = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => unknown };

setLang('ko');
const rooms: Room[] = [
  { id: 'lobby', name: null, order: 0 },
  { id: 'r_blog', name: '블로그팀', order: 2 },
  { id: 'r_dev', name: '개발팀', order: 1 },
  { id: 'r_old', name: '옛 방', order: 3, deletedAt: 1 },
];
const agents = new Map<string, Agent>([
  ['a1', { id: 'a1', roomId: 'r_blog' }],
  ['a2', { id: 'a2', roomId: 'r_dev' }],
  ['a3', { id: 'a3' }], // 소속 없음 → 로비
  ['a4', { id: 'a4', roomId: 'r_old' }], // 삭제된 방 → 로비
]);

test('실제로 거를 방: 살아 있는 방만, 고른 방이 없거나 사라지면 로비, 로비뿐이면 전체', () => {
  assert.equal(effectiveFilter(ALL, rooms), 'lobby'); // "전체"는 고를 수 없다 (예전 저장값)
  assert.equal(effectiveFilter('r_blog', rooms), 'r_blog');
  assert.equal(effectiveFilter('lobby', rooms), 'lobby');
  assert.equal(effectiveFilter('r_old', rooms), 'lobby'); // 삭제된 방
  assert.equal(effectiveFilter('r_nope', rooms), 'lobby'); // 목록에 없음
  assert.equal(effectiveFilter('lobby', [{ id: 'lobby' }]), ALL); // 로비뿐이면 고를 것이 없다
  assert.equal(effectiveFilter('r_blog', []), ALL); // 아직 목록을 받기 전
  assert.equal(effectiveFilter(null, rooms), 'lobby');
});

test('저장한 선택은 방 목록을 받은 뒤 그 방이 사라졌을 때만 지운다', () => {
  assert.equal(isGone('r_old', rooms), true);
  assert.equal(isGone('r_nope', rooms), true);
  assert.equal(isGone('r_blog', rooms), false);
  assert.equal(isGone(ALL, rooms), false);
  assert.equal(isGone('lobby', rooms), false);
  // 연결 전(빈 목록)·방 기능 없는 서버에서는 지우지 않는다 → 새로고침 후에도 선택 유지
  assert.equal(isGone('r_blog', []), false);
  assert.equal(isGone('r_blog', undefined), false);
});

test('전장: 지금 소속으로 거른다 (소속 없음·삭제된 방은 로비)', () => {
  const shown = (sel: string) => [...agents.values()].filter((a) => agentVisible(a, sel, rooms)).map((a) => a.id);
  assert.deepEqual(shown(ALL), ['a3', 'a4']); // 고른 방 없음 → 로비
  assert.deepEqual(shown('r_blog'), ['a1']);
  assert.deepEqual(shown('lobby'), ['a3', 'a4']);
  assert.deepEqual(shown('r_old'), ['a3', 'a4']); // 사라진 방 → 로비
  assert.deepEqual([...agents.values()].filter((a) => agentVisible(a, 'r_blog', [{ id: 'lobby' }])).length, 4); // 로비뿐이면 모두
});

test('로그: entry.roomId가 그 방이거나, 동료가 지금 그 방에 있으면 보인다', () => {
  const logs: { agentId: string | null; roomId?: string; text: string }[] = [
    { agentId: 'a1', text: '블로그 동료 일' },
    { agentId: 'a2', text: '개발 동료 일' },
    { agentId: null, roomId: 'r_blog', text: '블로그팀 방 규칙' },
    { agentId: null, text: '사무소 공통 로그' },
    { agentId: 'gone', text: '해고된 동료' },
    { agentId: 'a2', roomId: 'r_blog', text: '블로그 방 의뢰(지금은 개발팀 소속)' },
  ];
  const shown = (sel: string, ag: Map<string, Agent> | Agent[] = agents) => logs.filter((e) => logVisible(e, sel, ag, rooms)).map((e) => e.text);
  assert.equal(logs.filter((e) => logVisible(e, 'lobby', agents, [{ id: 'lobby' }])).length, logs.length); // 로비뿐이면 모두
  assert.deepEqual(shown('r_blog'), ['블로그 동료 일', '블로그팀 방 규칙', '블로그 방 의뢰(지금은 개발팀 소속)']);
  assert.deepEqual(shown('r_dev'), ['개발 동료 일', '블로그 방 의뢰(지금은 개발팀 소속)']);
  // 동료가 방을 옮기면 그 동료의 예전 로그도 새 방에서 보인다 (지금 소속 기준)
  const moved = new Map(agents); moved.set('a1', { id: 'a1', roomId: 'r_dev' });
  assert.deepEqual(shown('r_dev', moved), ['블로그 동료 일', '개발 동료 일', '블로그 방 의뢰(지금은 개발팀 소속)']);
  // 배열로 넘겨도 같다
  assert.deepEqual(shown('r_dev', [...moved.values()]), shown('r_dev', moved));
});

test('선택 칸 항목: 로비 + 지도 순서의 방, 인원 수 ("전체" 없음)', () => {
  assert.deepEqual(filterOptions(rooms, agents), [
    { value: 'lobby', label: '로비 (2)' },
    { value: 'r_dev', label: '개발팀 (1)' },
    { value: 'r_blog', label: '블로그팀 (1)' },
  ]);
  setLang('en');
  assert.equal(filterOptions(rooms, [])[0].label, 'Lobby (0)');
  setLang('ko');
});

test('저장: JSON 문자열, 읽기·쓰기 실패(사생활 보호 창 등)는 전체로 조용히', () => {
  const mem = new Map<string, string>();
  const storage: Storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(readFilter(storage), ALL);
  writeFilter(storage, 'r_blog');
  assert.equal(mem.get(STORAGE_KEY), '"r_blog"');
  assert.equal(readFilter(storage), 'r_blog');
  mem.set(STORAGE_KEY, '{깨진');
  assert.equal(readFilter(storage), ALL);
  mem.set(STORAGE_KEY, '42');
  assert.equal(readFilter(storage), ALL);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  assert.equal(readFilter(broken), ALL);
  assert.doesNotThrow(() => writeFilter(broken, 'r_blog'));
  assert.equal(readFilter(null), ALL);
});

test('팩 ui.room.names → 로비 기본 이름·지도 제목·버튼 (사용자 이름 우선, 없는 언어는 기본값)', () => {
  const terms = roomTerms({ ko: { map: '길드 지도', lobby: '길드 홀' }, en: { lobby: 'Guild Hall' } });
  assert.deepEqual(terms, {
    ko: { 'top.map': '🗺 길드 지도', 'map.title': '🗺 길드 지도', 'top.mapLabel': '길드 지도 보기', 'room.lobby': '길드 홀' },
    en: { 'room.lobby': 'Guild Hall' },
  });
  assert.deepEqual(roomTerms(undefined), {});
  try {
    setOverrides(terms);
    assert.equal(roomName({ id: 'lobby', name: null }), '길드 홀');
    assert.equal(roomName({ id: 'lobby', name: '우리 집' }), '우리 집'); // 사용자가 바꾼 이름 우선
    assert.equal(filterOptions(rooms, [])[0].label, '길드 홀 (0)');
    assert.equal(t('top.map'), '🗺 길드 지도');
    assert.equal(t('room.field'), '방'); // 문장 속 "방"은 바꾸지 않는다
    setLang('en');
    assert.equal(t('room.lobby'), 'Guild Hall');
    assert.equal(t('top.map'), '🗺 Map'); // en 값이 없으면 사전 그대로
    setLang('ko');
    setOverrides(null);
    assert.equal(t('room.lobby'), '로비');
  } finally { setOverrides(null); setLang('ko'); }
});

test('"선택한 동료만" + 방 필터: 선택한 동료가 거르는 방 밖이면 안내 (qa 경미)', async () => {
  const { logOutsideNote } = await import('../public/room-filter.js');
  const a1 = { ...agents.get('a1')!, name: '블로거' }; // 블로그팀
  assert.deepEqual(logOutsideNote({ logAgent: true, agent: a1, sel: 'r_dev', rooms }), { name: '블로거', room: '개발팀' });
  assert.equal(logOutsideNote({ logAgent: true, agent: a1, sel: 'r_blog', rooms }), null); // 같은 방
  assert.equal(logOutsideNote({ logAgent: true, agent: a1, sel: 'r_blog', rooms: [{ id: 'lobby' }] }), null); // 로비뿐 → 거르지 않음
  assert.equal(logOutsideNote({ logAgent: false, agent: a1, sel: 'r_dev', rooms }), null); // 동료만 보기 꺼짐
  assert.equal(logOutsideNote({ logAgent: true, agent: undefined, sel: 'r_dev', rooms }), null); // 선택 없음
  assert.deepEqual(logOutsideNote({ logAgent: true, agent: a1, sel: 'r_old', rooms }), { name: '블로거', room: '로비' }); // 사라진 방 → 로비
  assert.deepEqual(logOutsideNote({ logAgent: true, agent: a1, sel: 'lobby', rooms }), { name: '블로거', room: '로비' });
  assert.match(t('filter.logOutside', { name: '블로거', room: '개발팀' }), /블로거.*개발팀/);
});

// ───────── initRoomFilter (작은 가짜 DOM) — G2-F1: rooms 방송만 와도 목록·선택이 갱신돼야 한다 ─────────
function fakeSlot() {
  const listeners: Record<string, () => void> = {};
  const select = {
    options: [] as string[], labels: [] as string[], _value: '',
    get value() { return this._value; },
    set value(v: string) { this._value = this.options.includes(v) ? v : (this.options[0] ?? ''); },
    set innerHTML(html: string) { this.options = [...html.matchAll(/value="([^"]*)"/g)].map((m) => m[1]); this.labels = [...html.matchAll(/>([^<]*)<\/option>/g)].map((m) => m[1]); if (!this.options.includes(this._value)) this._value = this.options[0] ?? ''; },
    setAttribute() {}, addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; },
    pick(v: string) { this.value = v; listeners.change(); },
  };
  const label = { textContent: '' };
  const cls = new Set();
  const el = { hidden: false, set innerHTML(_: string) {}, querySelector: (s: string) => (s === 'select' ? select : label), classList: { toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c)) } };
  // 가짜 DOM: initRoomFilter가 쓰는 부분만 흉내 낸다
  return { el: el as typeof el & HTMLElement, select, cls };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('initRoomFilter: 고른 빈 방이 지워지면(rooms 방송만) 로비로 돌아가 전장·로그를 다시 그린다 (G2-F1)', async () => {
  const mem = new Map<string, string>(); const storage: Storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const { initRoomFilter } = await import('../public/room-filter.js');
  let rooms: Room[] = [{ id: 'lobby', name: null, order: 0 }, { id: 'r_empty', name: '빈 방', order: 1 }];
  const ag = new Map<string, Agent>([['a1', { id: 'a1' }]]); // 로비
  let draws = 0;
  const { el, select, cls } = fakeSlot();
  const f = initRoomFilter({ el, getRooms: () => rooms, getAgents: () => ag, onChange: () => draws++, storage });
  f.refresh();
  select.pick('r_empty');
  assert.equal(draws, 1);
  assert.equal(f.value(), 'r_empty');
  assert.equal(f.agentVisible(ag.get('a1')!), false);
  assert.ok(cls.has('on'));
  assert.equal(mem.get(STORAGE_KEY), '"r_empty"');

  // 빈 방 삭제: 동료 갱신 없이 rooms 목록만 바뀐다 → refresh 한 번으로 로비 저장·다시 그리기 (로비뿐이라 모두 보임)
  rooms = [rooms[0], { ...rooms[1], deletedAt: 1 }];
  f.refresh();
  assert.equal(f.value(), ALL);
  assert.equal(select.value, 'lobby');
  assert.ok(!select.options.includes('r_empty'));
  assert.ok(!select.options.includes(ALL));
  assert.ok(!cls.has('on'));
  assert.equal(mem.get(STORAGE_KEY), '"lobby"');
  assert.equal(f.agentVisible(ag.get('a1')!), true);
  await tick();
  assert.equal(draws, 2, '전장·로그를 다시 그려야 한다');
  assert.equal(el.hidden, true); // 로비만 남으면 숨김

  // 새 방 생성: 목록에 바로 나오고, 로비를 보는 상태가 된다 (a1은 로비 소속이라 그대로 보이지만 기준이 바뀌었으니 다시 그린다)
  rooms = [...rooms, { id: 'r_new', name: '새 방', order: 2 }];
  f.refresh();
  assert.ok(select.options.includes('r_new'));
  assert.ok(select.labels.includes('새 방 (0)'));
  assert.deepEqual(select.options, ['lobby', 'r_new']);
  assert.equal(f.value(), 'lobby');
  assert.equal(el.hidden, false);
  await tick();
  assert.equal(draws, 3);
});

test("app.js: 'rooms' 방송을 받으면 방 필터를 갱신한다 (G2-F1 회귀 방지)", async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../public/app.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf("case 'rooms':"), src.indexOf('break;', src.indexOf("case 'rooms':")));
  assert.match(body, /roomFilter\.refresh\(\)/);
});

test('initRoomFilter.select: 지도에서 방을 고르면 선택 칸·저장·다시 그리기가 따라오고, 지워진 방은 무시한다', async () => {
  const mem = new Map<string, string>(); const storage: Storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const { initRoomFilter } = await import('../public/room-filter.js');
  const rooms: Room[] = [{ id: 'lobby', name: null, order: 0 }, { id: 'r_dev', name: '개발팀', order: 1 }, { id: 'r_old', name: '옛 방', order: 2, deletedAt: 1 }];
  const ag = new Map<string, Agent>([['a1', { id: 'a1', roomId: 'r_dev' }], ['a2', { id: 'a2' }]]);
  let draws = 0;
  const { el, select, cls } = fakeSlot();
  const f = initRoomFilter({ el, getRooms: () => rooms, getAgents: () => ag, onChange: () => draws++, storage });
  f.refresh();
  assert.equal(f.select('r_dev'), true);
  assert.equal(f.value(), 'r_dev');
  assert.equal(select.value, 'r_dev');
  assert.equal(draws, 1);
  assert.ok(cls.has('on'));
  assert.equal(mem.get(STORAGE_KEY), '"r_dev"');
  assert.equal(f.agentVisible(ag.get('a1')!), true);
  assert.equal(f.agentVisible(ag.get('a2')!), false);

  assert.equal(f.select('r_old'), false, '지운 방');
  assert.equal(f.select('r_none'), false, '없는 방');
  assert.equal(f.value(), 'r_dev');
  assert.equal(draws, 1);

  // '전체'는 고를 수 없다(feat/map 정책): 방이 둘 이상이면 로비로 거른다
  assert.equal(f.select(ALL), true);
  assert.equal(select.value, 'lobby');
  assert.ok(cls.has('on'), '로비로 거르는 중이라 켜짐 표시가 남는다');
});

test('지도: 방 카드 더블클릭이 deps.goRoom(방 필터 select)으로 이어지고 카드 안 버튼은 제외한다', async () => {
  const { readFile } = await import('node:fs/promises');
  const map = await readFile(new URL('../../public/map.ts', import.meta.url), 'utf8');
  const h = map.slice(map.indexOf("addEventListener('dblclick'"), map.indexOf("menu.addEventListener('click'"));
  assert.match(h, /closest\('button/);
  assert.match(h, /closest\('\[data-room\]'\)/);
  assert.match(h, /deps\.goRoom\(card\.dataset\.room\)/);
  assert.match(h, /close\(\)/);
  const app = await readFile(new URL('../../public/app.ts', import.meta.url), 'utf8');
  assert.match(app, /goRoom: \(roomId\) => roomFilter\.select\(roomId\)/);
});

test('initRoomFilter.showAgent: 확인 필요 동료의 방으로 이동하고, 이미 그 방이거나 로비뿐이면 그대로', async () => {
  const mem = new Map<string, string>(); const storage: Storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const { initRoomFilter } = await import('../public/room-filter.js');
  let rooms: Room[] = [{ id: 'lobby', name: null, order: 0 }, { id: 'r_dev', name: '개발팀', order: 1 }, { id: 'r_ops', name: '운영', order: 2 }];
  const dev: Agent = { id: 'a1', roomId: 'r_dev' }, lobbyer: Agent = { id: 'a2' };
  const ag = new Map([['a1', dev], ['a2', lobbyer]]);
  let draws = 0;
  const { el, select } = fakeSlot();
  const f = initRoomFilter({ el, getRooms: () => rooms, getAgents: () => ag, onChange: () => draws++, storage });
  f.refresh();
  select.pick('r_ops'); draws = 0;
  assert.equal(f.agentVisible(dev), false, '다른 방을 보는 중이면 안 보인다');
  assert.equal(f.showAgent(dev), true);
  assert.equal(f.value(), 'r_dev');
  assert.equal(select.value, 'r_dev');
  assert.equal(f.agentVisible(dev), true);
  assert.equal(draws, 1);
  assert.equal(f.showAgent(dev), false, '이미 그 방');
  assert.equal(draws, 1);
  assert.equal(f.showAgent(lobbyer), true, '방 없는 동료는 로비로');
  assert.equal(f.value(), 'lobby');
  select.pick(ALL);
  assert.equal(f.showAgent(dev), true, '전체 보기에서도 그 방으로 이동');
  assert.equal(f.value(), 'r_dev');
  assert.equal(f.showAgent(null), false);

  rooms = [rooms[0]]; select.pick(ALL); draws = 0;
  assert.equal(f.showAgent(lobbyer), false, '로비뿐이면 고를 방이 없다');
  assert.equal(draws, 0);
});

test('app.js: 헤더 "확인 필요" 버튼은 고른 동료의 방으로 방 필터를 옮긴다', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../public/app.ts', import.meta.url), 'utf8');
  const start = src.indexOf("$('#btn-waiting').onclick");
  const body = src.slice(start, src.indexOf('};', start));
  assert.match(body, /roomFilter\.showAgent\(next\)/);
  assert.ok(body.indexOf('showAgent') < body.indexOf('select(next.id)'), '방을 먼저 바꾸고 고른다');
});

test('initRoomFilter getMarks: 방 이름 뒤에 퀘스트 표시(📜❗·📜▤·📜🔴), 이스케이프, 실패해도 필터는 그대로 (6.1)', async () => {
  const { initRoomFilter } = await import('../public/room-filter.js');
  const rooms: Room[] = [{ id: 'lobby', name: null, order: 0 }, { id: 'r_dev', name: '개발팀', order: 1 }];
  const ag = new Map<string, Agent>();
  const storage = { getItem: () => null, setItem() {} };
  let marks: Record<string, string> = { r_dev: '📜❗ 📜▤', lobby: '<b>' };
  const { el, select } = fakeSlot();
  const f = initRoomFilter({ el, getRooms: () => rooms, getAgents: () => ag, onChange() {}, storage, getMarks: () => marks });
  f.refresh();
  assert.ok(select.labels.find((l) => l.startsWith('개발팀'))!.endsWith(' 📜❗ 📜▤'));
  assert.ok(select.labels[0].endsWith(' &lt;b&gt;'), '이스케이프');
  marks = {}; f.refresh();
  assert.ok(select.labels.every((l) => !l.includes('📜')), '표시가 없어지면 지운다');
  const g = fakeSlot();
  const f2 = initRoomFilter({ el: g.el, getRooms: () => rooms, getAgents: () => ag, onChange() {}, storage, getMarks: () => { throw new Error('x'); } });
  assert.doesNotThrow(() => f2.refresh());
  assert.equal(g.select.options.length, 2);
  const h = fakeSlot(); // getMarks 없이(예전 호출)도 그대로
  initRoomFilter({ el: h.el, getRooms: () => rooms, getAgents: () => ag, onChange() {}, storage }).refresh();
  assert.equal(h.select.options.length, 2);
});
