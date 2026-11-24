import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang, getLang } from '../public/i18n.js';
import { TEMPLATES, templateNames, planTemplate, resultText, templatesHtml, createTemplateRunner, type CreateRoomMsg } from '../public/map-templates.js';
import { LOBBY_ID } from '../public/map.js';

type Room = { id: string; name: string | null; order: number; deletedAt?: number | null };
const withLang = async (lang: string, fn: () => unknown) => { const before = getLang(); setLang(lang); try { await fn(); } finally { setLang(before); } };
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const LOBBY: Room[] = [{ id: LOBBY_ID, name: null, order: 0 }];

test('템플릿: 방 이름은 현재 언어로, 규칙은 넣지 않는다', () => withLang('ko', () => {
  assert.deepEqual(TEMPLATES.map((x) => x.id), ['devContent', 'planDevQa', 'researchWriting']);
  assert.deepEqual(templateNames(TEMPLATES[0]), ['개발팀', '콘텐츠팀']);
  assert.deepEqual(templateNames(TEMPLATES[1]), ['기획', '개발', 'QA']);
  setLang('en');
  assert.deepEqual(templateNames(TEMPLATES[0]), ['Dev team', 'Content team']);
  for (const tpl of TEMPLATES) assert.deepEqual(Object.keys(tpl).sort(), ['id', 'rooms'], '템플릿에는 규칙 필드가 없다');
}));

test('계획: 로비만 있으면 모두 만들고, 이미 있는 이름(대소문자 무시)은 건너뛴다', () => withLang('ko', () => {
  assert.deepEqual(planTemplate('planDevQa', LOBBY), { create: ['기획', '개발', 'QA'], skip: [] });
  const rooms: Room[] = [...LOBBY, { id: 'r_1', name: 'qa', order: 1, deletedAt: null }, { id: 'r_2', name: '기획', order: 2, deletedAt: 1 }];
  const plan = planTemplate('planDevQa', rooms)!;
  assert.deepEqual(plan.create, ['기획', '개발'], '지운 방의 이름은 다시 쓸 수 있다');
  assert.deepEqual(plan.skip, [{ name: 'QA', reason: 'map.errDup' }]);
  // 로비 이름과 겹쳐도 건너뛴다
  assert.deepEqual(planTemplate('devContent', [{ id: LOBBY_ID, name: '개발팀', order: 0 }])!.skip.map((s) => s.name), ['개발팀']);
  assert.equal(planTemplate('nope', LOBBY), null);
}));

test('결과 안내: 모두 성공 / 일부 실패 / 전부 실패 / 모두 이미 있음 / 건너뜀 덧붙임', () => withLang('ko', () => {
  assert.match(resultText({ created: ['개발팀', '콘텐츠팀'] }), /^개발팀, 콘텐츠팀 방을 만들었어요/);
  assert.equal(resultText({ created: ['기획'], failed: ['개발', 'QA'] }), '일부 방을 만들지 못했어요: 개발, QA');
  assert.match(resultText({ failed: ['기획'] }), /만들지 못했어요. 연결을/);
  assert.equal(resultText({ skipped: ['개발팀', '콘텐츠팀'] }), '템플릿의 방이 모두 이미 있어요.');
  assert.match(resultText({ created: ['기획', '개발'], skipped: ['QA'] }), /만들었어요.*이미 있는 방은 건너뛰었어요: QA$/);
}));

test('버튼 HTML: 템플릿마다 버튼, 이름은 이스케이프, 연결이 없으면 disabled', () => withLang('ko', () => {
  const html = templatesHtml(esc);
  assert.equal((html.match(/data-map-template=/g) || []).length, TEMPLATES.length);
  assert.match(html, />개발팀 · 콘텐츠팀</);
  assert.match(html, /aria-label="기획 · 개발 · QA 방을 한 번에 만들기"/);
  assert.equal((templatesHtml(esc, ' disabled').match(/ disabled>/g) || []).length, TEMPLATES.length);
}));

// 가짜 서버: createRoom을 받으면 rooms에 추가 (reject에 든 이름은 거부)
function fakeServer({ reject = [] as string[], online = Infinity } = {}) {
  const rooms = [...LOBBY];
  const sent: CreateRoomMsg[] = [];
  let n = 0;
  return {
    rooms, sent,
    send(msg: CreateRoomMsg) {
      if (n++ >= online) return false;
      sent.push(msg);
      if (!reject.includes(msg.name)) rooms.push({ id: `r_${n}`, name: msg.name, order: n, deletedAt: null });
      return true;
    },
  };
}
const fastWait = () => Promise.resolve();

test('실행기: createRoom을 이름마다 보내고, 생긴 방만 성공으로 알린다', () => withLang('ko', async () => {
  const srv = fakeServer();
  const notes: string[] = [];
  const runner = createTemplateRunner({ send: srv.send, getRooms: () => srv.rooms, notify: (s) => notes.push(s), wait: fastWait });
  const res = await runner.run('planDevQa');
  assert.deepEqual(srv.sent, [{ type: 'createRoom', name: '기획' }, { type: 'createRoom', name: '개발' }, { type: 'createRoom', name: 'QA' }]);
  assert.deepEqual(res, { created: ['기획', '개발', 'QA'], failed: [], skipped: [] });
  assert.match(notes[0], /^기획, 개발, QA 방을 만들었어요/);
  // 다시 누르면 모두 이미 있다 → 아무것도 보내지 않는다
  const again = await runner.run('planDevQa');
  assert.equal(srv.sent.length, 3);
  assert.deepEqual(again, { created: [], failed: [], skipped: ['기획', '개발', 'QA'] });
  assert.equal(notes[1], '템플릿의 방이 모두 이미 있어요.');
}));

test('실행기: 서버가 거부한 방(방송에 안 나타남)은 시간이 지나면 실패로 알린다', () => withLang('ko', async () => {
  const srv = fakeServer({ reject: ['개발'] });
  const notes: string[] = [];
  let waited = 0;
  const runner = createTemplateRunner({ send: srv.send, getRooms: () => srv.rooms, notify: (s) => notes.push(s), timeoutMs: 300, pollMs: 100, wait: () => { waited++; return Promise.resolve(); } });
  const res = await runner.run('planDevQa');
  assert.deepEqual(res, { created: ['기획', 'QA'], failed: ['개발'], skipped: [] });
  assert.equal(waited, 3, 'timeoutMs/pollMs 만큼만 기다린다');
  assert.equal(notes[0], '일부 방을 만들지 못했어요: 개발');
}));

test('실행기: 연결이 끊기면 나머지는 보내지 않고, 실행 중 다시 누르면 무시한다', () => withLang('ko', async () => {
  const srv = fakeServer({ online: 1 });
  const notes: string[] = [];
  // 방송을 기다리는 동안을 붙잡아 둔다 (연결이 끊겨 못 보낸 방은 기다리지 않으므로, 보낸 '기획'이 아직 안 보이게 한다)
  let release!: (v?: unknown) => void;
  const gate = new Promise((r) => { release = r; });
  let visible = false;
  const runner = createTemplateRunner({ send: srv.send, getRooms: () => (visible ? srv.rooms : LOBBY), notify: (s) => notes.push(s), timeoutMs: 100, pollMs: 100, wait: () => gate });
  const first = runner.run('planDevQa');
  assert.equal(runner.busy, true);
  assert.equal(await runner.run('devContent'), null, '실행 중에는 무시');
  visible = true; release();
  const res = await first;
  assert.deepEqual(srv.sent.map((m) => m.name), ['기획']);
  assert.deepEqual(res, { created: ['기획'], failed: ['개발', 'QA'], skipped: [] });
  assert.equal(runner.busy, false);
  assert.equal(await runner.run('nope'), null);
}));
