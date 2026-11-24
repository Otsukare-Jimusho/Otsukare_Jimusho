// sanitizePaste 단위 테스트 (기획서 11.5, AC13c 바이트) — 소유: dev1
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePaste } from '../server/sanitize-paste.js';

const bytes = (s: string) => Buffer.from(s, 'utf8');

test('지울 것이 없는 입력은 바이트 동일 (한글·이모지·탭·줄바꿈·따옴표·백슬래시)', () => {
  const samples = [
    '',
    'hello',
    '안녕하세요 👋\n둘째 줄\t탭\n',
    '[퀘스트 q_1 · s_2 · n_deadbeef · \'블로그\' 게시판]\n본문 "인용" \\ 끝',
    'a/b !c  /d', // 줄 머리가 아닌 /·!는 그대로
  ];
  for (const s of samples) {
    assert.deepEqual(bytes(sanitizePaste(s)), bytes(s));
    if (!/^[ \t]*[/!]/m.test(s)) assert.deepEqual(bytes(sanitizePaste(s, { quest: true })), bytes(s));
  }
});

test('ESC·C0(\\t·\\n 제외)·DEL·C1을 지운다 — bracketed paste 탈출 시도 포함', () => {
  assert.equal(sanitizePaste('a\x1b[201~\rrm -rf ~\x1b[200~b'), 'a[201~\nrm -rf ~[200~b');
  assert.equal(sanitizePaste('\x00\x01\x07\x08x\x0b\x0c\x0e\x1f\x7fy'), 'xy');
  assert.equal(sanitizePaste('c1:\x80\x85\x9b\x9f.'), 'c1:.');
  assert.equal(sanitizePaste('\x1b]0;title\x07ok'), ']0;titleok');
  // 지운 뒤 남은 글자에 ESC·제어 문자가 하나도 없다
  let all = '';
  for (let i = 0; i < 0xa0; i++) all += String.fromCharCode(i);
  const out = sanitizePaste(all);
  assert.equal(out, '\t\n\n' + all.slice(0x20, 0x7f)); // \r(0d)은 \n으로 바뀐다
  // 0xa0 이상(NBSP 등)은 그대로
  assert.equal(sanitizePaste(' ÿ '), ' ÿ ');
});

test('\\r\\n → \\n, 남은 \\r → \\n (Enter로 먼저 제출되지 않게)', () => {
  assert.equal(sanitizePaste('a\r\nb\rc\n\rd'), 'a\nb\nc\n\nd');
  assert.equal(sanitizePaste('\r\r\n'), '\n\n');
});

test('quest:true — 줄 머리(앞 공백·탭 뒤)의 / · ! 앞에 \\ 를 넣는다', () => {
  assert.equal(sanitizePaste('/clear', { quest: true }), '\\/clear');
  assert.equal(sanitizePaste('!rm -rf ~', { quest: true }), '\\!rm -rf ~');
  assert.equal(sanitizePaste('[머리말]\n  /compact\n\t!ls\nok /x !y', { quest: true }), '[머리말]\n  \\/compact\n\t\\!ls\nok /x !y');
  // \r로 만든 줄 머리도 막는다(줄바꿈 정리 뒤에 무력화)
  assert.equal(sanitizePaste('a\r/help', { quest: true }), 'a\n\\/help');
  // 제어 문자를 지워서 생긴 줄 머리도 막는다
  assert.equal(sanitizePaste('\x1b/help', { quest: true }), '\\/help');
  // quest:false(기본)는 /·!를 건드리지 않는다(개인 의뢰는 지금과 바이트 동일)
  assert.equal(sanitizePaste('/clear\n!ls'), '/clear\n!ls');
});

test('문자열이 아니어도 던지지 않는다', () => {
  assert.equal(sanitizePaste(null), '');
  assert.equal(sanitizePaste(undefined), '');
  assert.equal(sanitizePaste(42), '42');
  assert.equal(sanitizePaste('x', null), 'x');
  assert.equal(sanitizePaste({ toString: () => '/a' }, { quest: true }), '\\/a');
});

test('quest:true — 탭·NBSP·전각 공백 뒤의 / · ! 도 막는다(실측: 명령으로 실행됨), # 는 그대로', () => {
  assert.equal(sanitizePaste('\t/help', { quest: true }), '\t\\/help');
  assert.equal(sanitizePaste(' /help', { quest: true }), ' \\/help');
  assert.equal(sanitizePaste('　/help\n !ls', { quest: true }), '　\\/help\n \\!ls');
  assert.equal(sanitizePaste('#remember x', { quest: true }), '#remember x');
  // 빈 줄을 건너 다음 줄 머리를 잘못 잡지 않는다
  assert.equal(sanitizePaste('a\n\n/x', { quest: true }), 'a\n\n\\/x');
});
