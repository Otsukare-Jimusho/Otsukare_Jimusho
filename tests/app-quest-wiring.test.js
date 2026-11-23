// app.js ↔ quest-ui.js(dev7) 연결 (기획서 6.1·6.2, team-plan 4절 "옛 서버·모듈 차이에도 화면이 멈추지 않는다")
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
// git core.autocrlf(Windows)로 CRLF 체크아웃돼도 \n 기준 정규식이 맞게 줄바꿈을 통일한다
const app = (await readFile(resolve(root, 'public/app.js'), 'utf8')).replace(/\r\n/g, '\n');

test('app.js는 quest-ui.js를 모듈 객체로 받고 모든 호출을 ?.()로 한다 (없는 export가 있어도 화면 전체가 멈추지 않게)', () => {
  assert.match(app, /import \* as questUi from '\.\/quest-ui\.js';/);
  assert.doesNotMatch(app, /import \{[^}]*\} from '\.\/quest-ui\.js'/, '이름 import는 export가 없으면 모듈 로드 자체가 실패한다');
  const calls = [...app.matchAll(/questUi\.(\w+)(\?\.)?\(/g)];
  assert.ok(calls.length >= 4, 'mountQuestView·renderQuests·questsEnabled·onQuestAck 호출');
  for (const c of calls) assert.ok(c[2], `questUi.${c[1]}는 ?.()로 부른다`);
  for (const name of ['mountQuestView', 'renderQuests', 'questsEnabled', 'onQuestAck']) assert.ok(app.includes(`questUi.${name}?.(`), `${name} 연결`);
});

test('quest-ui.js가 app.js가 기대는 기본 export를 갖고, 기능이 꺼지면 false', async () => {
  const q = await import('../public/quest-ui.js');
  for (const name of ['mountQuestView', 'renderQuests', 'questsEnabled']) assert.equal(typeof q[name], 'function', name);
  assert.equal(q.questsEnabled({}), false, '옛 서버(features 없음)');
  assert.equal(q.questsEnabled({ features: { boards: false } }), false);
  assert.equal(q.questsEnabled({ features: { boards: true } }), true);
});

test('기능이 꺼지면 퀘스트 보기에서 의뢰 보기로 되돌리고, 숨긴 📜 버튼 클릭은 무시한다', () => {
  assert.match(app, /if \(state\.orderView === 'quest' && !questsEnabled\(state\)\) state\.orderView = 'order';/);
  assert.match(app, /orderTab\.dataset\.orderView === 'quest' && !questsEnabled\(state\)\) return;/);
  for (const type of ['quest', 'questRemoved', 'board', 'boardSettings']) assert.match(app, new RegExp(`case '${type}':[^\\n]*onQuestState\\(\\)`), `${type} 방송 뒤 다시 그림`);
  assert.match(app, /case 'questAck':/);
});

test('방 필터를 바꾸면 퀘스트 보기도 바로 그 방 게시판으로 다시 그린다 (다음 방송을 기다리지 않는다)', () => {
  const onChange = app.match(/initRoomFilter\(\{[\s\S]*?onChange: \(\) => \{([^}]*)\}/);
  assert.ok(onChange, 'initRoomFilter onChange');
  assert.match(onChange[1], /renderQuestBoard\(\)/);
  assert.match(app, /function renderAll\(\) \{[\s\S]*?renderQuestBoard\(\);[\s\S]*?\n  \}/, '전체 다시 그리기(snapshot·언어 전환)에도 포함');
});

test('고용 창: 퀘스트 카드의 `고용하기 (직업)`은 직업을 미리 고르고 hire에 questId를 싣는다 (11.13·11.19)', () => {
  assert.match(app, /function openHire\(editId = null, \{ roomId = hireDefaultRoom\(\), job = null, questId = null \} = \{\}\)/);
  assert.match(app, /hire\.questId = editId \? null : questId \|\| null;/);
  assert.match(app, /type: 'hire',[^\n]*\.\.\.\(hire\.questId \? \{ questId: hire\.questId \} : \{\}\)/);
  assert.match(app, /openHire: \(roomId, \{ job, questId \} = \{\}\) => openHire\(null, \{ roomId, job, questId \}\)/);
});

test('상단 숫자·결과 검토 모달은 alerts.js 하나로 센다 (기능이 꺼지면 퀘스트·게시판을 넣지 않는다)', () => {
  const imp = app.match(/import \{([^}]*)\} from '\.\/alerts\.js';/);
  assert.ok(imp, 'alerts.js import');
  for (const name of ['countAlerts', 'cycleTargets', 'nextTarget']) assert.match(imp[1], new RegExp(`\\b${name}\\b`));
  assert.match(app, /quests: on \? state\.quests : \[\], boards: on \? state\.boards : \[\]/);
  const stats = app.match(/function renderStats\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(stats, /countAlerts\(alertInput\(\)\)/);
  assert.doesNotMatch(stats, /result === 'review'/, '예전 직접 집계를 남기지 않는다');
  const reviews = app.match(/function renderReviews\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(reviews, /reviewTasks, reviewQuests/);
  assert.match(reviews, /qb\.shell\.reviewQuest/);
  assert.match(reviews, /data-act="openQuest"/);
});

test('확인 필요 순환: cycleTargets 순서로 돌고, 퀘스트·게시판 차례면 방 필터 → 퀘스트 보기 → focusQuest', () => {
  const btn = app.match(/\$\('#btn-waiting'\)\.onclick = \(\) => \{[\s\S]*?\n  \};/)[0];
  assert.match(btn, /cycleTargets\(alertInput\(\)\)/);
  assert.match(btn, /nextTarget\(targets, cur\)/);
  assert.match(btn, /goQuest\(target\.roomId, target\.kind === 'quest' \? target\.id : null\)/);
  const go = app.match(/function goQuest\(roomId, questId = null\) \{[\s\S]*?\n  \}/)[0];
  assert.match(go, /if \(!questsEnabled\(state\)\) return false;/);
  assert.match(go, /roomFilter\.select\(roomId\)/);
  assert.match(go, /state\.orderView = 'quest'/);
  assert.match(go, /questUi\.focusQuest\?\.\(questId\)/);
});

test('게시판 터미널: id board:<roomId>, 입력·크기·붙기는 board* 명령 (contracts 4절)', () => {
  assert.match(app, /const BOARD_PREFIX = 'board:';/);
  assert.match(app, /type: 'boardPtyInput', roomId: boardRoomOf\(term\.id\), data: d/);
  assert.match(app, /type: 'boardResize', roomId: boardRoomOf\(term\.id\), cols, rows/);
  const fn = app.match(/function openBoardTerminal\(roomId\) \{[\s\S]*?\n  \}/)[0];
  assert.match(fn, /send\(\{ type: 'boardAttach', roomId \}\)/);
  assert.doesNotMatch(fn, /type: 'attach'/, '동료 attach에 board id를 넣지 않는다');
  assert.match(app, /openBoardTerminal,/, 'quest-ui deps로 넘긴다');
  assert.match(app, /'boardAttach', 'boardPtyInput', 'boardResize'\]\.includes\(msg\.type\)/, '끊겼을 때 토스트 없이 무시');
});

test('6.7·D-B2 상주 권장 기준 초과: boardNotice residentOver → 안내 토스트 + [필요할 때만으로 바꾸기] = setBoardSettings{mode:onDemand}', () => {
  assert.match(app, /case 'boardNotice': onBoardNotice\(m\); break;/);
  const f = app.match(/function onBoardNotice\(m\) \{[\s\S]*?\n  \}/)[0];
  assert.match(f, /m\?\.kind !== 'residentOver' \|\| !questsEnabled\(state\)\) return;/, '기능이 꺼져 있으면 아무것도 안 한다');
  assert.match(f, /state\.boardSettings\?\.mode !== 'onDemand'/, '이미 onDemand면 버튼 없이 안내만');
  assert.match(f, /type: 'setBoardSettings', patch: \{ mode: 'onDemand' \}, requestId/);
  assert.doesNotMatch(f, /send\([^)]*\)\s*;\s*\n\s*\}\s*;?\s*$/m, '누르기 전에는 보내지 않는다(Q2: 자동으로 바꾸지 않음)');
  assert.match(app, /case 'boardSettingsAck': if \(!onResidentAck\(m\)\) onBoardSettingsAck\(m\);/, '이 토스트의 저장 결과는 설정 창 결과와 섞지 않는다');
});

test('방 필터 표시·동료 카드 퀘스트로 출근·길드 게시판 오브젝트 (6.1·11.19): 기능이 꺼지면 모두 없다', () => {
  const marks = app.match(/getMarks: \(\) => \{[\s\S]*?\n    \},/)[0];
  assert.match(marks, /if \(!questsEnabled\(state\)\) return \{\};/);
  assert.match(marks, /b\.questBlocked \+ b\.questWarn && '📜❗', b\.questReview && '📜▤', \(b\.boardAlert \|\| b\.boardStopped\) && '📜🔴'/);
  assert.match(app, /function onQuestState\(\) \{\n    roomFilter\.refresh\(\);/, '퀘스트·게시판 방송 뒤 방 필터 표시도 갱신');
  const card = app.match(/function questOnlyHTML\(a\) \{[\s\S]*?\n  \}/)[0];
  assert.match(card, /if \(!a\.questOnly \|\| !questsEnabled\(state\) \|\| party\.mode\) return '';/);
  assert.match(card, /n \? t\('qb\.shell\.questOnlyHeld', \{ count: n \}\) : t\('qb\.shell\.questOnly'\)/, 'heldPersonal이 없는 서버면 건수 없이');
  assert.match(app, /if \(hold\) \{ if \(state\.agents\.has\(hold\.dataset\.releaseHold\)\) send\(\{ type: 'summon', id: hold\.dataset\.releaseHold \}\); return true; \}/, '[보류 풀기] = 기존 summon');
  const npc = app.match(/function renderBoardNpc\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(npc, /const b = questsEnabled\(state\) \? state\.boards\.find\(\(x\) => x\.roomId === roomId\) : null;/);
  assert.match(npc, /el\.classList\.toggle\('hidden', !b\);/);
  assert.match(npc, /goQuest\(r\)/);
  assert.match(app, /const boardAlert = questsEnabled\(state\) && state\.boards\.some\(\(b\) => boardCounts\(b\)\.alert\);/, '길드 ❗에 게시판 확인 대기·정지(사용자 정지 제외)');
  // 게시판 담당은 동료 목록(state.agents)에 없다 → 작업 중 n/총원·로그 동료 필터에 들지 않는다 (6.1)
  assert.doesNotMatch(app, /state\.agents\.set\([^)]*board/);
});

test('D-U7: 길드 게시판 오브젝트에 그 방 퀘스트 표시(❗ 결정 필요·카드 ❗ / ▤ 검토 대기) — 로비뿐이라 방 필터가 숨어도 보인다', () => {
  const npc = app.match(/function renderBoardNpc\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(npc, /const q = countAlerts\(alertInput\(\)\)\.byRoom\[roomId\];/);
  assert.match(npc, /q\.questBlocked \+ q\.questWarn/);
  assert.match(npc, /q\.questReview/);
  assert.match(npc, /board-npc-marks/);
  assert.match(npc, /\[label, \.\.\.marks\.map\(\(m\) => m\[2\]\)\]\.join\(' · '\)/, '읽는 이름에도 들어간다');
});

test("D-U10: 퀘스트 보기일 때 의뢰 패널 제목은 \"📜 '<방>' 퀘스트\" — 고른 동료 이름이 남지 않는다", () => {
  const f = app.match(/function renderOrderHeading\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(f, /if \(title\) title\.hidden = quest;/, '원래 제목(data-i18n 칸)은 숨긴다 — 언어 전환이 덮어쓰지 않게 글자는 건드리지 않는다');
  assert.match(f, /t\('qb\.shell\.questPanelTitle', \{ room: roomLabel\(!f \|\| f === 'all' \? LOBBY_ID : f\) \}\)/);
  assert.match(app, /function applyView\(\) \{\n[^\n]*\n[^\n]*\n    renderOrderHeading\(\);/);
  assert.match(app, /if \(state\.orderView !== 'quest'\) \$\('#order-target'\)\.innerHTML/);
});
