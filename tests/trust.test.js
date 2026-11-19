import test from 'node:test';
import assert from 'node:assert/strict';
import { screenText, isTrustPrompt, trustCursor } from '../server/trust.js';

// Claude Code 2.1.x가 실제로 그리는 신뢰 화면 (커서 이동·색 제어 문자 포함)
const prompt = (cursorOnYes) => [
  '\x1b[?25l\x1b[2K\x1b[1G', '─'.repeat(40), '\r\n',
  '\x1b[1mAccessing\x1b[1Cworkspace:\x1b[22m\r\n', 'C:\\work\\new-folder\r\n',
  'Quick\x1b[1Csafety\x1b[1Ccheck:\x1b[1CIs\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ccreated\x1b[1Cor\x1b[1Cone\x1b[1Cyou\x1b[1Ctrust?\r\n',
  '\x1b]8;id=x;https://code.claude.com/docs/en/security\x07Security guide\x1b]8;;\x07\r\n',
  cursorOnYes ? '\x1b[2C' : '\x1b[36m❯\x1b[1C\x1b[39m', 'No,\x1b[1Cexit\r\n',
  cursorOnYes ? '\x1b[36m❯\x1b[1C\x1b[39m' : '\x1b[2C', 'Yes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n',
  '\x1b[2mEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C·\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel\x1b[22m\r\n',
].join('');

test('신뢰 화면을 알아보고, 기본 커서가 "No, exit"인 것을 읽는다', () => {
  const text = screenText(prompt(false));
  assert.equal(isTrustPrompt(text), true);
  assert.equal(trustCursor(text), 'no');
});

test('아래 화살표로 다시 그린 화면에서는 마지막 커서("Yes")를 따른다', () => {
  const text = screenText(prompt(false) + prompt(true));
  assert.equal(trustCursor(text), 'yes');
  // 목록이 순환하므로 한 번 더 내리면 다시 No
  assert.equal(trustCursor(screenText(prompt(false) + prompt(true) + prompt(false))), 'no');
});

test('일반 시작 화면이나 권한 요청은 신뢰 화면으로 보지 않는다', () => {
  assert.equal(isTrustPrompt(screenText('\x1b[1mWelcome to Claude Code\x1b[22m\r\n❯ \r\n')), false);
  assert.equal(isTrustPrompt(screenText('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\nEsc to cancel')), false);
  assert.equal(trustCursor('no cursor here'), null);
});
