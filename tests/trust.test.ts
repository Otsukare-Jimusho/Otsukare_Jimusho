import test from 'node:test';
import assert from 'node:assert/strict';
import { screenText, isTrustPrompt, trustCursor, trustPromptKind } from '../server/trust.js';

// Claude Code 2.1.x가 실제로 그리는 신뢰 화면 (커서 이동·색 제어 문자 포함)
const prompt = (cursorOnYes: boolean) => [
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

// claude 2.1.330 모양(P0 실측): 단어 사이를 ESC[nG(열 절대 이동)로 그린다
const g = (words: string, col = 2) => {
  let out = '';
  for (const w of words.split(' ')) { out += `\x1b[${col}G${w}`; col += w.length + 1; }
  return out + '\r\r\n';
};
const folder330 = (cursorOnYes: boolean) => [
  '\x1b[?2026h', g('─'.repeat(40)),
  '\x1b[38;2;255;193;7m\x1b[1m', g('Accessing workspace:'), '\x1b[22m\x1b[39m',
  g('/work/new-folder'),
  g('Quick safety check: Is this a project you created or one you trust?'),
  '\x1b[2G\x1b]8;id=zaxmda;https://code.claude.com/docs/en/security\x07Security guide\x1b]8;;\x07\r\r\n',
  cursorOnYes ? g('No, exit', 4) : '\x1b[2G\x1b[38;2;177;185;249m❯' + g('No, exit', 4),
  cursorOnYes ? '\x1b[2G❯' + g('Yes, I trust this folder', 4) : g('Yes, I trust this folder', 4),
  g('Enter to confirm · Esc to cancel'),
].join('');
const addDir330 = (cursorOnYes: boolean) => [
  '\x1b7\x1b8', g('─'.repeat(40)),
  g('Adding a new directory:'), g('/work/other-repo'),
  g("This session hasn't worked here before. Is this a directory you created or one you trust?"),
  g("Claude Code'll be able to read, edit, and execute files here. Your answer holds for this session."),
  cursorOnYes ? g('No, exit', 4) : '\x1b[2G❯' + g('No, exit', 4),
  cursorOnYes ? '\x1b[2G❯' + g('Yes, add it', 4) : g('Yes, add it', 4),
  g('Enter to confirm · Esc to cancel'),
].join('');

test('2.1.330 신뢰 화면(ESC[nG로 그림)도 알아본다 — 종류 folder, 커서 읽기', () => {
  const text = screenText(folder330(false));
  assert.equal(isTrustPrompt(text), true);
  assert.equal(trustPromptKind(text), 'folder');
  assert.equal(trustCursor(text), 'no');
  assert.equal(trustCursor(screenText(folder330(false) + folder330(true))), 'yes');
});

test('--add-dir 확인 화면("Yes, add it")은 종류 addDir — 동료 경로의 isTrustPrompt는 false 그대로', () => {
  const text = screenText(addDir330(false));
  assert.equal(trustPromptKind(text), 'addDir');
  assert.equal(isTrustPrompt(text), false);
  assert.equal(trustCursor(text), 'no');
  assert.equal(trustCursor(screenText(addDir330(false) + addDir330(true))), 'yes');
});

test('두 화면이 차례로 뜨면 마지막에 그린 화면의 종류를 따른다', () => {
  assert.equal(trustPromptKind(screenText(folder330(false) + folder330(true) + addDir330(false))), 'addDir');
  assert.equal(trustPromptKind(screenText(addDir330(true) + folder330(false))), 'folder');
  // 예전 모양(ESC[1C)도 그대로
  assert.equal(trustPromptKind(screenText(prompt(false))), 'folder');
  assert.equal(trustPromptKind(screenText('Welcome\r\n❯ ')), null);
  assert.equal(trustPromptKind(null), null);
});

// 실제 claude 2.1.330이 PTY에 쓴 원문(P0 실측, 경로만 바꿈) — 고정 테스트 (D-P4)
import { readFileSync } from 'node:fs';
const fixture = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('2.1.330 원문: 시작 폴더 신뢰 화면 → folder, 커서 No', () => {
  const text = screenText(fixture('trust-folder-2.1.330.txt'));
  assert.equal(trustPromptKind(text), 'folder');
  assert.equal(isTrustPrompt(text), true);
  assert.equal(trustCursor(text), 'no');
});

test('2.1.330 원문: --add-dir 확인 화면 → addDir, 동료용 isTrustPrompt는 false, 커서 No', () => {
  const text = screenText(fixture('trust-adddir-2.1.330.txt'));
  assert.equal(trustPromptKind(text), 'addDir');
  assert.equal(isTrustPrompt(text), false);
  assert.equal(trustCursor(text), 'no');
});

test('2.1.330 원문: 폴더 신뢰 → --add-dir 화면이 이어서 뜰 때, 새 화면의 커서가 그려지기 전에는 null (앞 화면 "❯ Yes"를 읽지 않는다)', () => {
  const raw = fixture('trust-folder-then-adddir-2.1.330.txt');
  const full = screenText(raw);
  assert.equal(trustPromptKind(full), 'addDir');
  assert.equal(trustCursor(full), 'no');
  // addDir 머리줄 뒤 첫 ❯ 직전까지만 받은 순간 (시연에서 Enter를 너무 일찍 보낸 때)
  const head = raw.indexOf('Adding');
  const cut = raw.indexOf('❯', head);
  assert.ok(head > 0 && cut > head);
  const early = screenText(raw.slice(0, cut));
  assert.equal(trustPromptKind(early), 'addDir');
  assert.ok(early.slice(0, early.search(/Adding\s+a\s+new\s+directory/)).includes('❯'), '앞 화면 커서가 버퍼에 남아 있다');
  assert.equal(trustCursor(early), null);
  // 머리줄이 없는 글은 예전처럼 마지막 ❯
  assert.equal(trustCursor('x\n❯ Yes'), 'yes');
  assert.equal(trustCursor(null), null);
});
