// app.js ↔ quest-ui.js(dev7) 연결 (기획서 6.1·6.2, team-plan 4절 "옛 서버·모듈 차이에도 화면이 멈추지 않는다")
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const app = await readFile(resolve(root, 'public/app.js'), 'utf8');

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
