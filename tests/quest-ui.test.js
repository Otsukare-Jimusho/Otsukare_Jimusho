import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { mountQuestView, renderQuests, focusQuest, openPost, questsEnabled, questViewModel, questViewHTML } from '../public/quest-ui.js';

const root = resolve(import.meta.dirname, '..');

test('옛 서버(features 없음)·꺼짐에서는 퀘스트 기능이 꺼진 것으로 본다', () => {
  assert.equal(questsEnabled(undefined), false);
  assert.equal(questsEnabled({}), false);
  assert.equal(questsEnabled({ features: {} }), false);
  assert.equal(questsEnabled({ features: { boards: false } }), false);
  assert.equal(questsEnabled({ features: { boards: true } }), true);
});

test('뼈대: 공개 함수는 던지지 않고 아무것도 하지 않는다', () => {
  assert.doesNotThrow(() => renderQuests({}));
  const view = mountQuestView(null, {});
  assert.doesNotThrow(() => view.render());
  const v2 = mountQuestView({}, { send() {}, t: (k) => k, state: {} });
  assert.doesNotThrow(() => { v2.render(); renderQuests({ features: { boards: true } }); });
  assert.equal(focusQuest('q1'), false);
  assert.equal(openPost('r1'), false);
  assert.equal(questViewModel({}, 'r1'), null);
  assert.equal(questViewHTML(null, (k) => k), '');
  v2.destroy();
});

test('index.html: 퀘스트 보기 버튼·컨테이너는 기본으로 숨겨져 있다', async () => {
  const html = await readFile(resolve(root, 'public/index.html'), 'utf8');
  assert.match(html, /<button[^>]*id="order-view-quest"[^>]*\bhidden\b/);
  assert.match(html, /<div class="quest-body" id="quest-body" hidden>/);
  assert.match(html, /href="\/quest\.css"/);
  assert.match(html, /<dialog id="board-settings-dialog"/);
});
