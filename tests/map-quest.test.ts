// 지도의 퀘스트 게시판 진입·배지 (기획서 6.1·6.8). 지도는 DOM 모듈이라 소스 모양을 검사하고, 동작은 헤드리스 확인(병합 요청에 기록)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// 소스 글을 읽는다: dist/tests에서 두 단계 위 = 저장소 루트 (dist는 tsc가 다시 쓴 코드라 모양이 다르다)
const root = resolve(import.meta.dirname, '..', '..');
// git core.autocrlf(Windows)로 CRLF 체크아웃돼도 \n 기준 정규식이 맞게 줄바꿈을 통일한다
const lf = (s: string) => s.replace(/\r\n/g, '\n');
const map = lf(await readFile(resolve(root, 'public/map.ts'), 'utf8'));
const app = lf(await readFile(resolve(root, 'public/app.ts'), 'utf8'));
const fn = (src: string, name: string) => src.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`))?.[0] || '';

test('방 메뉴 `📜 퀘스트 게시판에 의뢰`: 기능이 꺼지면 숨기고, 동료 0명이어도 누를 수 있고, 못 누르면 이유를 보인다', () => {
  const post = fn(map, 'postItem');
  assert.match(post, /if \(!q\?\.enabled\) return '';/, '꺼지면 항목 자체를 숨긴다');
  assert.doesNotMatch(post, /members/, '동료 수로 막지 않는다');
  assert.match(post, /disabled title="\$\{esc\(why\)\}"/);
  assert.match(post, /map-menu-why/);
  assert.match(map, /\+ postItem\(r\.id\)/);
  assert.match(map, /else if \(act === 'post'\) \{ close\(\); deps\.postQuest\?\.\(roomId\); \}/, '지도를 닫고 app이 방 필터 → 보기 → 입력칸');
  const getQ = app.match(/getQuestMap: \(\) => \(\{[\s\S]*?\n    \}\),/)![0];
  assert.match(getQ, /qb\.shell\.mapPostOffline/);
  assert.match(getQ, /qb\.shell\.mapPostFull/);
  assert.match(getQ, /questUi\.waitingCount\?\.\(state\.quests, roomId\)/, '대기 수는 quest-ui와 같은 규칙(holdsSlot 제외)');
  assert.match(app, /postQuest: \(roomId\) => \{ if \(goQuest\(roomId\)\) \{ try \{ questUi\.openPost\?\.\(roomId\);/);
});

test('방 카드 배지는 alerts.js byRoom으로: 📜❗(결정 필요 + 카드 ❗) · 📜▤ · 📜🔴(확인 대기·정지·사용자 정지)', () => {
  const b = fn(map, 'questBadges');
  assert.match(b, /q\?\.enabled \? q\.byRoom\?\.\[roomId\] : null/);
  assert.match(b, /b\.questBlocked \+ b\.questWarn/);
  assert.match(b, /b\.questReview/);
  assert.match(b, /b\.boardAlert \|\| b\.boardStopped/);
  assert.match(map, /\$\{questBadges\(r\.id\)\}/);
  assert.match(app, /byRoom: countAlerts\(alertInput\(\)\)\.byRoom/);
  assert.match(app, /function onQuestState\(\) \{[^}]*map\.render\(\)/, '퀘스트·게시판 방송 뒤 지도도 다시 그린다');
});

test('사무소 카드 `⚙ 게시판 설정`: 사무소 규칙 버튼 밖 형제 버튼, 새 서버면(꺼져 있어도) 보인다, 옛 서버면 없다', () => {
  assert.match(map, /<\/button>`\n      \+ \(questMap\(\)\?\.settings && deps\.openBoardSettings \? `<button type="button" class="btn small office-boards" data-map-board-settings/);
  assert.match(map, /if \(e\.target\.closest\('\[data-map-board-settings\]'\)\) \{[\s\S]*?deps\.openBoardSettings\?\.\(\);/);
  assert.match(app, /settings: !!state\.features && typeof state\.features\.boards === 'boolean'/);
});

test('지도 getQuestMap은 예외가 나도 지도 전체를 멈추지 않는다', () => {
  assert.match(map, /const questMap = \(\) => \{ try \{ return deps\.getQuestMap\?\.\(\) \|\| null; \} catch \{ return null; \} \};/);
});

test('방 만들기 안내(A-17)·방 지우기 확인의 활성 퀘스트 수(E13): 기능이 꺼지면 없다', () => {
  const f = fn(map, 'renderAskBoard');
  assert.match(f, /if \(q\?\.enabled && spec\.kind === 'create'\)/);
  assert.match(f, /b\.mode === 'onDemand' \? 'qb\.shell\.newRoomBoardOnDemand' : 'qb\.shell\.newRoomBoardAlways', \{ model \}/);
  assert.match(f, /const model = !b\.model \? 'opus' : b\.model === 'default' \? t\('qb\.shell\.bsModelDefault'\) : b\.model;/, "'default'는 설정 창 라벨로");
  assert.match(f, /data-map-ask-board-settings/);
  assert.match(f, /else if \(q\?\.enabled && spec\.kind === 'delete' && r\)/);
  assert.match(f, /if \(n\) html = esc\(t\('qb\.shell\.deleteActiveQuests', \{ count: n \}\)\)/, '활성 퀘스트가 없으면 줄도 없다');
  assert.match(f, /el\.hidden = !html;/);
  assert.match(map, /renderAskBoard\(spec, r\);/);
  assert.match(app, /activeQuests: \(roomId\) => state\.quests\.filter\(\(q\) => q\.roomId === roomId && ACTIVE_QUEST\.has\(q\.status\)\)\.length/);
});

test('📜는 퀘스트에만: 방 규칙 표시는 📏, 받는 지시 보기는 📄 (qa3 권고 b)', async () => {
  const roomUi = lf(await readFile(resolve(root, 'public/room-ui.ts'), 'utf8'));
  const { t } = await import('../public/i18n.js');
  assert.match(map, /aria-label="\$\{esc\(t\('map\.rulesBadge'\)\)\}">📏<\/span>/);
  assert.match(map, /\$\{hasRules\(r\) \? '📏 ' : ''\}/, '방 옮기기 메뉴');
  assert.match(roomUi, /\$\{r\.rules \? ' 📏' : ''\}/, '고용 창 방 목록');
  for (const lang of ['ko', 'en']) {
    assert.ok(t('map.viewRules', {}, lang).startsWith('📏'), lang);
    assert.ok(!t('prompt.view.title', { name: 'x' }, lang).includes('📜'), lang);
  }
});
